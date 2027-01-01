# Event Catalog

**Status:** created 2026-12-04 on the founder's decisions (rounds 9 to 11). A separate document is the standard source for domain events. **It is mostly an unreviewed inventory:** the three external-cancellation names are official **domain events**; everything else is taken from the code by a search and carries no approved meaning, schema or owner. Nothing here is implemented; no code emits the external-cancellation events.

**Corrections of my own earlier versions (read them first).**
1. Version 1 listed 76 actions and 6 topics (a search for `action: '...'` and `topic: '...'` only).
2. Version 2 listed 90 actions and 34 "topics". **That was also wrong:** four of the 34 (`audit.anchor`, `followup.tick`, `privacy.retention`, `tracking.poll`) are handler keys in `worker.ts` for which I found no `outbox.enqueue` producer; they look like scheduled jobs, not outbox topics. Version 3 (this one) separates them.
3. This version is based on **two methods**: a regular-expression search, and a read-only **TypeScript AST scan** of every call of `audit.record` and `outbox.enqueue` (section 8.3). The AST scan is the more reliable of the two; it is **still not a proof of completeness**.

## 1. Kinds of entry (founder: rounds 10 and 11)
| Kind | What it is | Catalog part |
|---|---|---|
| **Action** | a row of `audit_logs` (field `action`): a record that something was done. Not every action is an event | section 5, the Action Catalog |
| **Topic** | a row of `outbox` (field `topic`): a message relayed to consumers (the transport) | section 6, the Event/Message Catalog |
| **Domain event** | a named business fact with a schema, a producer, consumers and metadata | section 7 |
**Actions and domain events are different kinds and must have different identifiers** (founder, round 11, Y2): a name is **either** an action identifier **or** a domain event name, never both. Entries are listed one by one; grouping by domain is only a way to organise them, and never replaces the entries. How a domain event name relates to a topic name (the same string or not) is **not decided**.

## 2. Convention (as it exists in the database)
- An audit `action` and an outbox `topic` must match `^[a-z_]+(\.[a-z_]+)+$`: lowercase, dot-separated, an underscore inside a word, at least two parts.
- The first part is the area (`approval`, `auth`, `order`, `shipping`, ...). Names belong to an **event namespace** and are not permission names (permissions have their own namespaces, for example `shipments.*`).
- A name that is official is used the same way in the code, the documents and the contracts. **No dual emission** of two names for one fact.
- Audit rows are append-only and hash-chained. An outbox payload must not contain personal data (`0001_foundation.sql`: "Payloads must not contain PII").

## 3. Fields every entry must state
Name; kind; meaning (one sentence); producer; consumers; the keys of the data or the payload and its **schema**; the actor; the tenant rule; the evidence level if any; what must not be in the data; status; the deciding document. In the inventory tables only the name, the files that contain it, the consumer found and the schema found are filled by a search; **the other fields are empty on purpose**.

## 4. Statuses
| Status | Meaning |
|---|---|
| OFFICIAL | decided by the founder; name and meaning fixed; changing either needs a new founder decision |
| PROPOSED | named in a design document; not chosen |
| INVENTORY | found in the code; not reviewed; no meaning claimed beyond its name |

## 5. Action Catalog (audit actions)
### 5.1 Official: the audit actions of the external-cancellation operations (decided 2026-12-04, round 12)
The three external-cancellation names of section 7.1 are **domain events**. The staff operations that record them leave audit records under **their own action identifiers**, which are different strings (founder: actions and domain events do not share an identifier).
| Action identifier | Operation | Related domain event (for reading only) |
|---|---|---|
| `shipping.external_cancellation.report` | staff report that a cancellation was requested at the carrier | `shipping.external_cancellation_reported` |
| `shipping.external_cancellation.record_reference` | staff record the reference or ticket issued by the carrier | `shipping.external_cancellation_reference_recorded` |
| `shipping.external_cancellation.verify` | the system or staff **verify** the carrier's final result from its official API | `shipping.external_cancellation_confirmed` **only if** the verification succeeds under the rules of 7.2 |
**Checked:** each identifier matches the audit rule `^[a-z_]+(.[a-z_]+)+$`; none equals any of the three event names; none equals a name already in the inventory. **Not stated by the founder and not assumed:** that each action emits exactly one event. The third action can end without a `confirmed` event (a failed or insufficient verification), so the relation is "may lead to", not one to one. The keys of `data` are not written yet; **not in the data:** a TOTP code, a secret, free text taken as proof.
Earlier designs that wrote the three event names as audit actions are **superseded** by this section.

### 5.2 Proposed
| Name | Kind | Meaning | Where proposed |
|---|---|---|---|
| `shipping.late_success_recorded` | action (as proposed) | a successful carrier result for an old send was kept as evidence instead of being applied | the options document, J.1. **Not chosen**; the founder decides after TF1-B, the evidence model and the event semantics are complete. Whether it is an action or a domain event is also open |
| `auth.step_up.challenge_issued` | action | a step-up challenge was issued to an actor for one protected action | ADR-016 section 3.4 and `docs/phase-11/O22_STEP_UP_DESIGN.md` (Round 19). **Emitted since 11.B.3** (`modules/identity/application/use-cases/step-up.ts`); `data`: action, targetType, targetId, policyVersion, expiresAt |
| `auth.step_up.verification_failed` | action | a step-up code was wrong or its step already used; recorded and counted although the request is refused (commit-then-refuse) | same documents. **Emitted since 11.B.3**; `data`: action, reason (`WRONG_CODE` / `STEP_ALREADY_USED`), attempt, policyVersion. **Not in the data:** the code or the secret |
| `auth.step_up.quota_exceeded` | action (as proposed) | a step-up quota (attempts per challenge, failures per actor and tenant, or new challenges per binding) was exceeded. Only the first refusal in each rolling 15-minute window is audited; the window start is tracked by the column `quota_refusal_audited_at` (Round 26, option B). Since 11.B.3 it is emitted for the challenge quota only (the other limits refuse without an audit event) | same documents. **Emitted since 11.B.3**; `data`: action, policyVersion, issuedInWindow, limit |
The three `auth.step_up.*` names match the audit rule of section 2 and equal no name in section 7. **Since 11.B.3 (2026-12-10) they are emitted** by the step-up infrastructure, as audit actions, with the `data` keys above, and are also listed in section 5.3; the rows stay here for their history. No protected action exists yet, so in production they appear only when a member holding a dedicated carrier permission requests a challenge.

### 5.3 Inventory of actions found in the code (130)
Sources: the AST scan of `audit.record` (88 distinct literal names, including four conditionals of two literals; `shipping.import_row_refused` added by 11.B.1, `membership.role_granted`, `membership.role_revoked` by 11.B.2, the three `auth.step_up.*` names by 11.B.3 and `carrier.import_refused` by 11.B.5 on 2026-12-10) plus 9 names that reach `audit.record` through helper functions of the orders and payments modules (found by the regular-expression search). The names of later steps are added by hand. On 2026-12-25 the table was compared with every name of this form in the code, also those that go through a helper or are written in SQL: thirteen were missing, one of them new (`order.confirm_refused`), and are in it now. Producer = files under `apps/api/src` that contain the literal. Schema: none found beyond `data jsonb`.
| Action | Producer files | Schema | Status |
|---|---|---|---|
| `analytics.dashboard_read` | modules/analytics/application/dashboard.ts | none found | INVENTORY |
| `approval.decided` | modules/exports/application/approvals.ts | none found | INVENTORY |
| `approval.invalidated` | modules/exports/application/approval-lifecycle.ts<br>modules/notifications/application/notifications.ts | none found | INVENTORY |
| `approval.item_rejected` | modules/exports/application/approvals.ts | none found | INVENTORY |
| `approval.requested` | modules/exports/application/approvals.ts<br>modules/notifications/application/notifications.ts | none found | INVENTORY |
| `auth.login.enrollment_required` | modules/identity/application/use-cases/login.ts | none found | INVENTORY |
| `auth.login.succeeded` | modules/identity/application/session-issuer.ts | none found | INVENTORY |
| `auth.logout` | modules/identity/application/use-cases/sessions.ts | none found | INVENTORY |
| `auth.mfa.enabled` | modules/identity/application/use-cases/mfa-enrollment.ts | none found | INVENTORY |
| `auth.mfa.enrollment_started` | modules/identity/application/use-cases/mfa-enrollment.ts | none found | INVENTORY |
| `auth.refresh.reuse_detected` | modules/identity/application/use-cases/sessions.ts | none found | INVENTORY |
| `auth.step_up.challenge_issued` | modules/identity/application/use-cases/step-up.ts | see 5.2 (11.B.3) | INVENTORY |
| `auth.step_up.quota_exceeded` | modules/identity/application/use-cases/step-up.ts | see 5.2 (11.B.3) | INVENTORY |
| `auth.step_up.verification_failed` | modules/identity/application/use-cases/step-up.ts | see 5.2 (11.B.3) | INVENTORY |
| `carrier.file_b_started` | modules/shipping/application/file-b-start.ts | none found; `data`: batchId, decisionId, shippingAccountId, carrierCode, placeholders, simulated, stepUp (method, step; never the code); written with the version change and the placeholder rows (ADR-016 §3.4, 11.B.6b; only while the R-13 switch is on) | INVENTORY |
| `carrier.file_b_start_refused` | modules/shipping/application/file-b-start.ts | none found; `data`: reason (`OPERATOR_NOT_ALLOWED` / `IDENTITY_UNVERIFIED` / `FILE_B_NOT_ELIGIBLE` / `ROLE_CONFLICT` / `SEPARATION_OF_DUTIES` / `NO_ELIGIBLE_SUBMITTER`), actorKind, assignmentId or rule when known; written in its own transaction, the start rolled back (ADR-016 O-37, O-41, 11.B.6b) | INVENTORY |
| `carrier.reconciliation_requested` | modules/shipping/application/submit-approved-item.ts<br>modules/shipping/application/resolution.ts | none found; `data`: by `SYSTEM` (actor none, reason = the error code that sent the row to MANUAL_RECONCILIATION, Q6) or `USER` (actor the requester, requestId, reason) (ADR-016 O-13, 11.B.9a, 11.B.9b) | INVENTORY |
| `carrier.outcome_resolved` | modules/shipping/application/resolution.ts | none found; `data`: resolutionId, requestId, outcome (FOUND / CONFIRMED_ABSENT), from (MANUAL_RECONCILIATION / MANUAL_SUBMITTING), waybill, evidenceSha256, stepUp (method, step; never the code) (ADR-016 MR2, 11.B.9b) | INVENTORY |
| `carrier.resolution_refused` | modules/shipping/application/resolution.ts | none found; `data`: reason (`OPERATOR_NOT_ALLOWED` / `RESOLVER_ROLE_MISSING` / `ROLE_CONFLICT` / `RESOLVER_NOT_ELIGIBLE` / `SEPARATION_OF_DUTIES` / `NO_ELIGIBLE_RESOLVER`), actorKind, rule; written in its own transaction, the resolution rolled back (ADR-016 O-21, O-25, 11.B.9b) | INVENTORY |
| `carrier.import_refused` | modules/shipping/application/result-import.ts | none found; `data`: reason (`OPERATOR_NOT_ALLOWED` / `IDENTITY_UNVERIFIED`), actorKind, assignmentId; written in its own transaction (ADR-016 O-36, O-40, 11.B.5) | INVENTORY |
| `carrier.post_submission_change` | modules/shipping/application/tracking.ts | none found; `data`: carrierCodSent, carrierCodAccepted, liveFinalCod, resultStatus; the COD of an order changed after it was sent, for a carrier row that has no shipment (ADR-016 O-07) | INVENTORY |
| `catalog.product_created` | modules/catalog/application/use-cases.ts | none found | INVENTORY |
| `catalog.product_updated` | modules/catalog/application/use-cases.ts | none found | INVENTORY |
| `catalog.variant_created` | modules/catalog/application/use-cases.ts | none found | INVENTORY |
| `catalog.variant_updated` | modules/catalog/application/use-cases.ts | none found | INVENTORY |
| `customer.address_added` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `customer.address_updated` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `customer.consent_recorded` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `customer.created` | modules/customers/application/use-cases.ts<br>modules/live/application/comment-processor.ts | none found | INVENTORY |
| `customer.identity_linked` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `customer.risk_event_recorded` | modules/risk/application/risk.ts | none found | INVENTORY |
| `customer.updated` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `customer.viewed` | modules/customers/application/use-cases.ts | none found | INVENTORY |
| `drill.data_generated` | cli/drill/one06-data.ts (SQL) | none found; `data`: via, runId, ordersPerTenant; only in a shop of the ONE-06 drill | INVENTORY |
| `export.file_downloaded` | modules/exports/application/files.ts | none found | INVENTORY |
| `export.files_generated` | modules/exports/application/files.ts | none found | INVENTORY |
| `export.version_generated` | modules/exports/application/versions.ts | none found | INVENTORY |
| `integration.social_account_connected` | modules/integrations/application/use-cases.ts | none found | INVENTORY |
| `integration.social_account_disconnected` | modules/integrations/application/use-cases.ts | none found | INVENTORY |
| `keys.reencrypted` | modules/keys/application/reencrypt.ts | none found | INVENTORY |
| `live.code_added` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `live.consolidated` | modules/live/application/consolidation.ts | none found | INVENTORY |
| `live.created` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `live.ended` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `live.started` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `membership.created` | modules/tenancy/infrastructure/provisioning.ts (SQL) | none found; `data`: roles, via `platform`; a member added by the platform or by the seed | INVENTORY |
| `membership.role_granted` | modules/identity/application/use-cases/dedicated-roles.ts | none found; `data`: kind `GRANT`, role, recipientUserId, before, after, reason (11.B.2, O-20, Y-3) | INVENTORY |
| `membership.role_revoked` | modules/identity/application/use-cases/dedicated-roles.ts | none found; `data`: kind `REVOKE` or `SELF_REVOKE` (actor = the member), role, recipientUserId, before, after, reason (11.B.2, O-33) | INVENTORY |
| `membership.roles_changed` | modules/identity/application/use-cases/members.ts<br>the function `system_role_change_audit` (SQL, 0054) | none found; since 11.B.2 `data` also has `reason` (Y-3) and `after` is read back (dedicated roles kept) | INVENTORY |
| `message.cancelled` | modules/messaging/application/messaging.ts | none found | INVENTORY |
| `message.drafted` | modules/messaging/application/messaging.ts | none found | INVENTORY |
| `message.refused` | modules/messaging/application/messaging.ts | none found | INVENTORY |
| `message.sent` | modules/messaging/application/messaging.ts | none found | INVENTORY |
| `message_template.created` | modules/messaging/application/messaging.ts | none found | INVENTORY |
| `operator.assigned` | modules/operations/application/use-cases.ts | none found | INVENTORY |
| `ops.assignment_created` | modules/operations/application/use-cases.ts | none found | INVENTORY |
| `ops.dashboard_read` | modules/operations/application/use-cases.ts | none found | INVENTORY |
| `ops.request` | modules/identity/application/use-cases/authenticate-request.ts | none found | INVENTORY |
| `order.cancelled` | modules/orders/application/cancel.ts | none found; `data`: releasedItems (the number of lines whose stock went back), and reason when a person cancelled the order directly, or changeRequestId when an approved request ended it (step E2 of 11.E; actor none when the worker did it) | INVENTORY |
| `order.change_applied` | modules/orders/application/apply-change.ts | none found; `data`: changeRequestId, parts, undoParts, goods (item, quantity from and to), money (shipping fee, order discount, line discounts, each from and to), finalCod from and to; no address and no notes: `parts` says that they changed (ADR-016 §3.3 point 6, step E1 of 11.E) | INVENTORY |
| `order.change_approved`, `order.change_rejected` | modules/order-changes/application/use-cases.ts | none found; `data`: changeRequestId, kind; the note stays on the request | INVENTORY |
| `order.change_decision_refused` | modules/order-changes/application/use-cases.ts | none found; `data`: changeRequestId, decision, reason (the code of the refusal; a 404 and a wrong body are not written), actorKind; written in its own transaction (ADR-016 W-4) | INVENTORY |
| `order.change_ended` | modules/order-changes/application/desk.ts | none found; `data`: changeRequestId, kind, status (`APPLIED`: the order is cancelled; `FAILED`), reason (a code, for `FAILED`); only for a cancellation: a change ends with `order.change_applied`. Actor none when the worker ended it, as after a report of the carrier (step E2 of 11.E) | INVENTORY |
| `order.change_evidence_read` | modules/order-changes/application/cancellation-use-cases.ts | none found; `data`: changeRequestId, outcomeId, evidenceSha256; every read of a file behind an outcome | INVENTORY |
| `order.change_outcome_recorded` | modules/order-changes/application/desk.ts | none found; `data`: changeRequestId, part, outcome, reason (a code), codOnPortal (11.E-B10); for a cancellation no part, but parcelEnd, evidenceSha256, and shipmentEventId when the carrier itself reported it (then the actor only wrote it down: none for the worker, or the person whose approval or `/finish` came first) | INVENTORY |
| `order.change_requested` | modules/order-changes/application/desk.ts | none found; `data`: changeRequestId, kind, parts, undoParts, orderVersion, parcelState, parcelTracked, noPickupStated; the typed reason stays on the request | INVENTORY |
| `order.change_withdrawn` | modules/order-changes/application/use-cases.ts | none found; `data`: changeRequestId, kind | INVENTORY |
| `order.confirmed` | modules/orders/application/use-cases.ts (by hand)<br>modules/exports/application/approvals.ts (one for each draft that a decision approves) | none found; `data`: empty by hand, decisionId and source `approval` by a decision (ADR-016 §3.1, step 4 of 11.D) | INVENTORY |
| `order.confirm_refused` | modules/orders/application/use-cases.ts | none found; `data`: reason (`CONFIRMER_ROLE_MISSING` / `CONFIRMER_NOT_ELIGIBLE` / `OPERATOR_NOT_ALLOWED`), actorKind; somebody who may not do it tried to confirm an order by hand; written in its own transaction (ADR-016 W-4, step 5 of 11.D) | INVENTORY |
| `order.created` | modules/orders/application/use-cases.ts | none found | INVENTORY |
| `order.hold_opened` | modules/shipping/application/order-hold.ts | none found; `data`: holdId, caseNo, event, source | INVENTORY |
| `order.hold_evidence_read` | modules/shipping/application/hold-resolution.ts | none found; `data`: eventId, caseNo, evidenceSha256 | INVENTORY |
| `order.hold_resolved` | modules/shipping/application/hold-resolution.ts, adopt-late-waybill.ts | none found; `data`: holdId, caseNo, decision, evidenceSha256, stepUp | INVENTORY |
| `order.hold_resolution_refused` | modules/shipping/application/hold-resolution.ts | none found; `data`: reason, actorKind, requiredRole and the detail of the refusal; written in its own transaction | INVENTORY |
| `order.late_waybill_kept` | modules/shipping/application/adopt-late-waybill.ts | none found; `data`: holdId, caseNo, adoptionId, shipmentId, sourceResultId, carrierCode, waybill, sourceAttempts, sourceLastSentAt, evidenceGrade, evidenceVerified, lookup, codSent, codAccepted, codAcceptedSource, codAcceptedVerified, exceptionCode, liveFinalCod, paymentStatus, codChangeAcknowledged, attestedCancelled, cancellationIsAttestation (ADR-016 K-1, K-5, K-6; 2026-12-21; written with `order.hold_resolved` decision `KEEP_LATE_WAYBILL`) | INVENTORY |
| `order.late_waybill_keep_refused` | modules/shipping/application/adopt-late-waybill.ts | none found; `data`: reason (role, separation of duties or a K-4 / K-6 code), actorKind, requiredRole and the detail of the refusal; written in its own transaction (ADR-016 K-3, K-4) | INVENTORY |
| `order.item_added` | modules/live/application/comment-processor.ts<br>modules/orders/application/use-cases.ts | none found | INVENTORY |
| `order.opened_later` | modules/live/application/comment-processor.ts | none found; `data`: no, originalOrderId, originalContentVersion, originalWas (`SUBMITTED` / `CANCELLED`), livestreamId, reviewItemId, commentId, itemId, variantId, quantity; never the reason, which stays in the review item (ADR-016 T-11, part 2 of 11.F). The first line has no `order.item_added` of its own | INVENTORY |
| `order.item_removed` | modules/orders/application/use-cases.ts | none found | INVENTORY |
| `order.item_updated` | modules/orders/application/use-cases.ts | none found | INVENTORY |
| `order.stock_reallocated` | modules/live/application/consolidation.ts | none found | INVENTORY |
| `order.updated` | modules/orders/application/use-cases.ts | none found | INVENTORY |
| `payment.recorded` | modules/payments/application/use-cases.ts | none found | INVENTORY |
| `payment.refund_recorded` | modules/payments/application/use-cases.ts | none found | INVENTORY |
| `payment.rejected` | modules/payments/application/use-cases.ts | none found | INVENTORY |
| `payment.verified` | modules/payments/application/reconciliation.ts<br>modules/payments/application/use-cases.ts | none found | INVENTORY |
| `payments.payee_account_added` | modules/payments/application/reconciliation.ts | none found | INVENTORY |
| `policy.activated` | modules/policies/application/policies.ts | none found | INVENTORY |
| `policy.proposed` | modules/policies/application/policies.ts | none found | INVENTORY |
| `policy.rejected` | modules/policies/application/policies.ts | none found | INVENTORY |
| `privacy.customer_erased` | modules/privacy/application/privacy.ts | none found | INVENTORY |
| `privacy.dsr_erase_refused` | modules/privacy/application/privacy.ts | none found | INVENTORY |
| `privacy.dsr_exported` | modules/privacy/application/privacy.ts | none found | INVENTORY |
| `privacy.retention_run` | modules/privacy/application/privacy.ts | none found | INVENTORY |
| `queue.dead_letter_replayed` | modules/worker-operations/application/use-cases.ts | none found | INVENTORY |
| `reconciliation.match_rejected` | modules/payments/application/reconciliation.ts | none found | INVENTORY |
| `reconciliation.statement_imported` | modules/payments/application/reconciliation.ts | none found | INVENTORY |
| `review.dismissed` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `review.resolved` | modules/live/application/use-cases.ts | none found | INVENTORY |
| `review.resolved_by_ai_proposal` | modules/live/application/apply-ai-review.ts | none found | INVENTORY |
| `service_authorization.granted` | modules/operations/application/use-cases.ts | none found; since 11.B.5 `data` also has kind (`GRANT` / `REGRANT`), reason, previousAuthorizationId | INVENTORY |
| `service_authorization.revoked` | modules/operations/application/use-cases.ts | none found; since 11.B.5 `data`: reason, scopes | INVENTORY |
| `shipment.created` | modules/shipping/application/tracking.ts<br>modules/shipping/application/adopt-late-waybill.ts | none found; the kept shipment adds `origin` LATE_WAYBILL_ADOPTION and `adoptionId` (K-1) | INVENTORY |
| `carrier.absence_declaration_incident` | modules/shipping/application/adopt-late-waybill.ts | none found; `data`: sourceResultId, carrierCode, absenceVerifiedAt, adoptionId, evidenceGrade; an adoption contradicted a verified absence (E-1 … E-5), an incident against the adapter's E-4 declaration (ADR-016 K-5, Q11) | INVENTORY |
| `shipment.end_confirmed` | modules/shipping/application/tracking.ts | none found; `data`: status, occurredAt, source; the carrier reported the end that a person had recorded (11.E-B4) | INVENTORY |
| `shipment.exception_resolved` | modules/shipping/application/tracking.ts | none found | INVENTORY |
| `shipment.followup_handed_to_staff` | modules/shipping/application/followup.ts | none found; `data`: shipmentId, reason (`NO_CHANNEL` / `LEVELS_EXHAUSTED`), level, actor `system:followup` | INVENTORY |
| `shipment.followup_resolved` | modules/shipping/application/followup.ts | none found | INVENTORY |
| `shipment.followup_sent` | modules/shipping/application/followup.ts | none found; `data`: shipmentId, level, channel, nextDueAt, actor `system:followup` | INVENTORY |
| `shipment.followup_started` | modules/shipping/application/followup.ts | none found | INVENTORY |
| `shipment.followup_stopped` | modules/shipping/application/followup.ts | none found | INVENTORY |
| `shipment.post_submission_change` | modules/shipping/application/tracking.ts | none found | INVENTORY |
| `shipment.status_changed` | modules/shipping/application/tracking.ts<br>modules/shipping/application/parcel-end.ts (source `MANUAL`: a person recorded the end, 11.E-B4, B6) | none found; `data`: from, to, occurredAt, source | INVENTORY |
| `shipping.account_connected` | modules/shipping/application/accounts.ts | none found | INVENTORY |
| `shipping.account_disabled` | modules/shipping/application/accounts.ts | none found | INVENTORY |
| `shipping.cod_remittance_imported` | modules/shipping/application/remittance.ts | none found | INVENTORY |
| `shipping.dispatch_completed` | modules/shipping/application/dispatch.ts | none found; since 11.B.8b `data` also has unknownCount (OD-5) | INVENTORY |
| `shipping.version_completed` | modules/shipping/application/lookups.ts, resolution.ts, dispatch.ts | none found; a PARTIALLY_SUBMITTED version became SUBMITTED (ADR-016 OD-5). `data`: by `SCHEDULED_LOOKUP` (a lookup found the last unknown item, 11.B.8b), `RESOLUTION` (a person resolved it, 11.B.9b) or `LATE_ANSWER` (the last waybill came after its round had ended, SHP-05) | INVENTORY |
| `shipping.dispatch_started` | modules/shipping/application/dispatch.ts | none found | INVENTORY |
| `shipping.import_row_refused` | modules/shipping/application/result-import.ts | none found; `data`: versionId, reason (`ORDER_ALREADY_SUBMITTED`), lineNo, approvalItemId, liveResultId, liveSource, liveStatus (ADR-016 PC-2, 11.B.1) | INVENTORY |
| `shipping.results_imported` | modules/shipping/application/result-import.ts | none found; since 11.B.1 `data` also has `orderAlreadySubmitted` (count) | INVENTORY |
| `shipping.retry_started` | modules/shipping/application/dispatch.ts | none found | INVENTORY |
| `shipping.retry_closed_stale` | modules/shipping/application/submit-approved-item.ts | none found; `data`: approvalItemId, orderId, reason, basis; a failed attempt that cannot be at the carrier is closed, because its version or its approval no longer counts (ADR-016 O-08), or because a change of its order was approved or its order was cancelled by request (`reason` = `CHANGE_REQUEST_APPROVED`, 11.E-B3) | INVENTORY |
| `shipping.simulator_faults_queued` | modules/shipping/application/accounts.ts | none found | INVENTORY |
| `shipping.submission_refused` | modules/shipping/application/submit-approved-item.ts | none found; for `reason` = `ORDER_ALREADY_SUBMITTED` (11.B.1) `data` also has orderId and detectedBy (`PRECHECK` with liveResultId, liveStatus, liveSource; or `UNIQUE_INDEX`, written in a fresh transaction, R-16); for `CHANGE_REQUEST_OPEN` (11.E-B8) orderId and changeRequestId | INVENTORY |
| `shipping.submission_requested` | modules/shipping/application/submit-approved-item.ts | none found | INVENTORY |
| `shipping.submission_result` | modules/shipping/application/submit-approved-item.ts | none found | INVENTORY |
| `shipping.absence_checked` | modules/shipping/application/submit-approved-item.ts | none found; `data`: carrier, shippingAccountId, clientOrderCode, answer `ABSENT`, criteria `{e1 … e5}`, simulated, outcome (`ABSENT_VERIFIED` / `ABSENT_NOT_VERIFIED` / `ABSENCE_ALREADY_RECORDED`); the evidence of every ABSENT lookup (ADR-016 Y-1, Z-1, 11.B.8a) | INVENTORY |
| `tenant.provisioned` | the function `platform_provision_tenant` (SQL, 0054) | none found; `data`: slug, owner_user_id, principal, reasonCode | INVENTORY |
| `tenant.bootstrapped` | cli/bootstrap/bootstrap-tenant-core.ts (SQL) | none found; `data`: via, principal, ownerUserId; the first shop of an environment | INVENTORY |

## 6. Event/Message Catalog (outbox topics) (38)
Sources: the AST scan of `outbox.enqueue` (24 distinct literal names) plus 6 names that reach it through the helpers of the orders and payments modules. The names of later steps are added by hand; on 2026-12-25 the table was compared with the handlers, and the three that were missing are in it now. Consumer = a handler of that name in `apps/api/src/worker-handlers.ts` (split from `worker.ts` in 11.H.1; the table still says "worker.ts handler"). The queue of each topic is in `apps/api/src/worker-queues.ts` (11.H.4); a topic with a handler and without a route stops the start of the worker. **No schema registry exists**; the payload is an object built at the call site. The trace id of an event is a column (`outbox_events.trace_id`, 0058) and an optional field of the queued job, never part of the payload (ADR-022 WO-2); the same holds for the replay number (`outbox_events.replay_count`, 0059). A new handler topic also needs a line in `modules/worker-operations/application/topic-permissions.ts`, or its dead events cannot be replayed; a test compares the two. In audit `data` the key `_trace` is reserved for the audit writer.
| Topic | Producer files | Consumer | Schema | Status |
|---|---|---|---|---|
| `ai.review_decided` | modules/ai/application/ai.ts | worker.ts handler | none found | INVENTORY |
| `approval.granted` | modules/exports/application/approvals.ts<br>modules/notifications/application/notifications.ts | worker.ts handler | none found | INVENTORY |
| `approval.invalidated` | modules/exports/application/approval-lifecycle.ts<br>modules/notifications/application/notifications.ts | worker.ts handler | none found | INVENTORY |
| `approval.rejected` | modules/exports/application/approvals.ts<br>modules/notifications/application/notifications.ts | worker.ts handler | none found | INVENTORY |
| `approval.requested` | modules/exports/application/approvals.ts<br>modules/notifications/application/notifications.ts | worker.ts handler | none found | INVENTORY |
| `carrier.cod_mismatch` | modules/shipping/application/result-import.ts<br>modules/shipping/application/submit-approved-item.ts | worker.ts handler | none found | INVENTORY |
| `carrier.exception_opened` | modules/shipping/application/tracking.ts | worker.ts handler (does nothing) | `{ resultId, orderId, kind }`, kind `POST_SUBMISSION_FINANCIAL_CHANGE` (ADR-016 O-07) | INVENTORY |
| `carrier.item_failed` | modules/shipping/application/submit-approved-item.ts | worker.ts handler | none found | INVENTORY |
| `carrier.item_succeeded` | modules/shipping/application/result-import.ts<br>modules/shipping/application/submit-approved-item.ts | worker.ts handler | none found; since 11.B.7 a File B completion adds `orderId` and `late` (approval no longer effective): the handler then also runs the post-submission COD check after creating the shipment (OD-7 (5), O-07) | INVENTORY |
| `carrier.submit_item` | modules/shipping/application/dispatch.ts | worker.ts handler | none found | INVENTORY |
| `consolidation.completed` | modules/live/application/consolidation.ts | worker.ts handler | none found | INVENTORY |
| `export.files_generated` | modules/exports/application/files.ts | worker.ts handler | none found | INVENTORY |
| `export.version_generated` | modules/exports/application/versions.ts | worker.ts handler | none found | INVENTORY |
| `export.version_stale` | modules/exports/application/versions.ts | worker.ts handler | none found | INVENTORY |
| `followup.handed_to_staff` | modules/shipping/application/followup.ts | worker.ts handler | none found | INVENTORY |
| `livestream.ended` | modules/live/application/use-cases.ts | worker.ts handler | none found | INVENTORY |
| `membership.roles_changed` | modules/identity/application/use-cases/members.ts | worker.ts handler | none found | INVENTORY |
| `message.sent` | modules/messaging/application/messaging.ts | worker.ts handler | none found | INVENTORY |
| `order.cancelled` | modules/orders/application/cancel.ts | worker.ts handler | `{ orderId, version }` | INVENTORY |
| `order.change_decided` | modules/order-changes/application/use-cases.ts | worker.ts handler: tells the person who asked | `{ orderId, changeRequestId, kind }` | INVENTORY |
| `order.change_ended` | modules/order-changes/application/desk.ts | worker.ts handler: tells the person who asked; sent only when somebody else, the carrier or the worker brought an approved cancellation to its end | `{ orderId, changeRequestId, kind }` | INVENTORY |
| `order.change_requested` | modules/order-changes/application/desk.ts | worker.ts handler: tells everybody who can decide now, except the person who asked; if that is nobody, the owners | `{ orderId, changeRequestId, kind }` | INVENTORY |
| `order.changed` | modules/live/application/comment-processor.ts<br>modules/live/application/consolidation.ts<br>modules/orders/application/use-cases.ts<br>modules/orders/application/apply-change.ts (an approved change of a sent order)<br>modules/privacy/application/privacy.ts (an erasure, for each order whose ship-to it replaced) | worker.ts handler | none found | INVENTORY |
| `order.confirmed` | modules/orders/application/use-cases.ts (by hand)<br>modules/exports/application/approvals.ts (one for each draft that a decision approves) | worker.ts handler: a check of the versions after a confirmation by hand, nothing after one by a decision (ADR-016 11.D-A5) | `{ orderId, version }`, from a decision also `{ decisionId, source: 'approval' }` | INVENTORY |
| `order.created` | modules/orders/application/use-cases.ts | worker.ts handler | none found | INVENTORY |
| `order.hold_opened` | modules/shipping/application/order-hold.ts | worker.ts handler (does nothing) | `{ orderId, holdId, caseNo }` | INVENTORY |
| `order.hold_resolved` | modules/shipping/application/hold-resolution.ts<br>modules/shipping/application/adopt-late-waybill.ts | worker.ts handler: ends an approved cancellation of the order that waited for it (step E2 of 11.E) | `{ orderId, holdId, caseNo, decision }` | INVENTORY |
| `order.late_waybill_kept` | modules/shipping/application/adopt-late-waybill.ts | worker.ts handler: the post-submission COD check of the order (N-2, ADR-016 K-6). It is sent together with `order.hold_resolved`, which looks at the cancellation of the order | `{ orderId, adoptionId, shipmentId, codChangeAcknowledged }` | INVENTORY |
| `carrier.absence_declaration_incident` | modules/shipping/application/adopt-late-waybill.ts | worker.ts handler (no-op until the web screens) | `{ orderId, sourceResultId, carrierCode, absenceVerifiedAt, adoptionId, evidenceGrade }` (ADR-016 K-5, Q11) | INVENTORY |
| `payment.recorded` | modules/payments/application/reconciliation.ts<br>modules/payments/application/use-cases.ts | worker.ts handler | none found | INVENTORY |
| `payment.refund_recorded` | modules/payments/application/use-cases.ts | worker.ts handler | none found | INVENTORY |
| `payment.rejected` | modules/payments/application/reconciliation.ts<br>modules/payments/application/use-cases.ts | worker.ts handler: a check of the versions, then as after `order.hold_resolved` | none found | INVENTORY |
| `payment.verified` | modules/payments/application/reconciliation.ts<br>modules/payments/application/use-cases.ts | worker.ts handler: the same | none found | INVENTORY |
| `policy.activated` | modules/policies/application/policies.ts | worker.ts handler | none found | INVENTORY |
| `shipment.exception_opened` | modules/shipping/application/tracking.ts | worker.ts handler (does nothing) | `{ shipmentId, kind }`, kind `SECONDARY_SHIPMENT_MOVED`, `MOVED_AFTER_CANCELLATION` or `POST_SUBMISSION_FINANCIAL_CHANGE` | INVENTORY |
| `shipment.status_changed` | modules/shipping/application/tracking.ts<br>modules/shipping/application/parcel-end.ts | worker.ts handler: follow-ups stop at an end, the outcome counts for the risk of the buyer, then as after `order.hold_resolved`; from `CANCELLED` also the post-submission COD check (11.E-B4) | `{ shipmentId, orderId, from, to }`; events from before step E2 of 11.E have only `shipmentId` and `to` | INVENTORY |
| `shipping.dispatch_completed` | modules/shipping/application/dispatch.ts | worker.ts handler | none found | INVENTORY |
| `webhook.received` | modules/integrations/application/use-cases.ts | worker.ts handler | none found | INVENTORY |

### 6.1 Scheduled topics (5)
Corrected by 11.H.3 (ADR-022 WO-4): these are outbox topics. A schedule inserts them for each shop with an empty payload and a trace id of its own, straight in SQL and not through `outbox.enqueue`. Every schedule is off, so today nothing inserts them. The scheduling writes no audit record (a named exception, SECURITY_AND_PRIVACY §3.5); the use cases audit what they do.

| Name | Where | Producer | Note |
|---|---|---|---|
| `audit.anchor` | worker-handlers.ts | the command `job-schedules` | hourly; `AnchorAuditHead` |
| `followup.tick` | worker-handlers.ts | the command `job-schedules` | every 15 min; `RunFollowUps` |
| `privacy.retention` | worker-handlers.ts | the command `job-schedules` | daily; `RunRetention` |
| `tracking.poll` | worker-handlers.ts | the command `job-schedules` | every 30 min; `PollActiveShipments` |
| `carrier.lookups_due` | worker-handlers.ts (11.B.8b) | `outbox_schedule_lookups()` (0069), called by the worker | every 30 s for shops with a due lookup; `RunDueLookups`. `npm run carrier:lookups` runs the same use case without an event |

## 7. Domain events
### 7.1 Official: external cancellation (decided 2026-12-04, rounds 7, 8, 10 and 11)
They are **domain events**, not action identifiers (founder, round 11). They record a cancellation that authorised staff performed **directly with the carrier, outside LiveCommerce**. They never say that the system cancelled a waybill and never choose which waybill to cancel.
| Name | Meaning | Evidence level | Emitted when |
|---|---|---|---|
| `shipping.external_cancellation_reported` | staff report that a cancellation of waybill W was requested at the carrier | `STAFF_ATTESTED` | the report is recorded |
| `shipping.external_cancellation_reference_recorded` | a ticket or reference issued by the carrier for the request is recorded | `CARRIER_REFERENCE_ONLY` | the reference is recorded (also the level used when freshness or contract cannot be proven, see 7.2) |
| `shipping.external_cancellation_confirmed` | the carrier's final result is a cancellation, **verified** | `CARRIER_VERIFIED` only | **only after a verified final cancelled result**; never because staff asked for or reported a cancellation. Refused in production until a real adapter is built, tested and reviewed |
**Nothing sends them today** (read 2026-12-26). They belong to the second waybill of an order after a late success (options document, L3); the permission for it was never built, and keeping a late waybill sends none (ADR-016 K-4 point 4). The cancellation of a sent order by request (step E2 of 11.E) is another flow with a rule of its own, ADR-016 §3.3 step 3a: a person records it with a file, and the parcel keeps a mark until the carrier itself reports the end. It sends none of them either; its names are `order.change_outcome_recorded`, `shipment.status_changed` with the source `MANUAL`, and `shipment.end_confirmed`.
**Not in the payload of any of them:** a TOTP code, a secret, free text taken as proof, personal data of the recipient (an outbox payload may not carry personal data). The keys of the payload and its JSON Schema are **not written yet**; they follow the structure of section 8.

### 7.2 Rule for `CARRIER_VERIFIED` (founder, round 11, Y3)
Recorded only if, **at the time of recording**: the status was read **directly from the official API of the carrier, not from a cache**, the response is **no older than 5 minutes**, it is for the **right carrier and the right waybill**, and the final state is **cancelled** (`ACCEPTED` and `PENDING` are not a cancellation result). If the API gives a status timestamp it must be checked; if it gives none, the contract of the API must be **proven** to give a live, uncached status; **if that is not proven, only `CARRIER_REFERENCE_ONLY` may be recorded**. What I found about this is in the options document, round 11.

### 7.3 Other domain events
None is defined yet. Each needs a name, a schema, a producer, the consumers and the metadata. They are **not filled** for any name in this document: that is a review per name, not done.

## 8. The machine-readable catalog and its CI tests (founder, round 11, Y7) — **design only, nothing built**
### 8.1 Decided
- **YAML** is the machine-readable catalog. **JSON Schema Draft 2020-12** describes the event envelope and the payload. Every action, topic and domain event has **its own entry**; grouping by domain is only organisation.
- **CI tests, required:** (1) the registry is unique and every entry has its metadata and schema; (2) a **TypeScript AST scan** of **all** producer call sites; (3) every emitted name exists in the catalog; (4) **no dynamic or unregistered names**; (5) a payload is valid against its JSON Schema, and compatibility and version rules hold.
### 8.2 What the repository gives (read, not run)
- **Not chosen:** the file path, the key names of the YAML entry and the version scheme. None is set here.
- **The AST scan is feasible.** I ran a **read-only** scan on 2026-12-04 with the TypeScript compiler already in the repository. It found **82 call sites of `audit.record`** and **30 of `outbox.enqueue`** in `apps/api/src`.
### 8.3 Result of the scan (call sites, not names)
| Port | Call sites | Name is a literal | Conditional of two literals | Name comes from a variable |
|---|---|---|---|---|
| `audit.record` | 82 | 75 | 4 | **3** |
| `outbox.enqueue` | 30 | 28 | 0 | **2** |
The **five** call sites with a variable are helpers (`orders/application/use-cases.ts` lines 27 and 28, `payments/application/use-cases.ts` lines 38 and 40, `shipping/application/followup.ts` line 126): the name is a parameter of a function and the literal is written at the caller. **Under rule 4 ("no dynamic names") these five fail.** The founder ruled in round 14 (section 8.3.3) that they are to be refactored.
### 8.3.1 Ruling on a choice between two literals (founder, round 12)
An expression that chooses between **two fixed literals** is allowed **if** all of these hold: every literal is in the catalog; the AST scanner can determine **every** branch; the payload fits **the schema of each branch**; and there is no string concatenation, no name generated from a template, no runtime lookup and no name taken from the database or from configuration. The founder applies this to the **four** call sites found and creates **no unverified exception**.
Reading of the four sites (not run; code read on 2026-12-04):
| Site | Names | Payload of the two branches |
|---|---|---|
| `live/application/use-cases.ts` line 85 | `live.started`, `live.ended` | the same: `{}` |
| `live/application/use-cases.ts` line 350 | `review.resolved`, `review.dismissed` | **differs by branch**: both carry `kind` and `commentId`; the resolved branch adds `variantId` and `quantity` through a conditional spread of the same condition as the name |
| `policies/application/policies.ts` line 130 | `policy.activated`, `policy.rejected` | the same keys: `key`, `version`, `previousVersion`, `value` |
| `shipping/application/dispatch.ts` line 81 | `shipping.dispatch_started`, `shipping.retry_started` | the same keys: `versionId`, `shippingAccountId`, `carrier`, `items`, `simulated` |
What this means for the rule: **all four are literal-only, with no concatenation, template, lookup or config**, so they pass the "no dynamic names" part. They pass the whole rule **only when** the two names are in the catalog (they are in the inventory, not yet official) and **each branch has a schema**; **no schema exists** for any of them. The `policy.*` payload includes `value`, a free JSON value, so its schema cannot be tight.

### 8.3.2 Ruling on the `review.*` site (founder, round 13)
**Split the call for each branch that has a different name.** Each branch has **its own literal name**; the **shared condition may be shared**; the AST scanner must be able to check **every** branch; **both branches are tested**; **dynamic names, template strings, concatenation and runtime lookup are forbidden**. If the branches emit the **same** name, one call site after the branches may be shared.
Differences to report:
1. The names `review.resolved` and `review.dismissed` are **audit actions**, not domain events (the founder's wording says "event name"). The rule is read here as applying to **action identifiers**; I state it so that it is not read as making them events.
2. **The ruling names only `review.*`.** Round 12 (8.3.1) allowed a choice between two literals at the **other three** sites (`live.*`, `policy.*`, `shipping.dispatch_started` and `shipping.retry_started`) under conditions. **It is not stated whether those three are also to be split** or stay allowed under 8.3.1. I do not extend the ruling.
3. Splitting is a **code change** and is not made.
4. After the split, the two `review.*` calls each have a fixed payload shape: the resolved call carries `variantId` and `quantity`, the dismissed call does not; the conditional spread disappears, which is what makes the per-branch schema checkable.

### 8.3.3 Rulings of rounds 13 and 14 for the remaining sites (founder)
- **The three other two-literal sites** (`live.started`/`live.ended`, `policy.activated`/`policy.rejected`, `shipping.dispatch_started`/`shipping.retry_started`) **are split into separate calls per branch** when the names differ, by the same rule as `review.*` (round 14). **This replaces the permission of 8.3.1 to keep a choice between two literals at those three sites.** Each branch has a fixed literal, its payload fits the schema of its event, the scanner determines each branch, each branch has its own test. No conditional identifier, concatenation, template-generated name or runtime lookup.
- **The five sites that pass a name as a variable are refactored** so that the name is a **literal directly at the call site**, one call for each branch if the names differ. Every literal is in the catalog, each payload fits its schema, the scanner recognises every branch, a test covers each. **No variable alias** (this excludes a helper whose parameter is a typed list of names, which I had proposed), no dynamic name, no concatenation, no runtime lookup.
- **Scale (read, not changed):** the orders helper has 7 callers and the payments helper 4; the follow-up closure has 3. **The five sites become about 25 literal call sites.** The two outbox/audit pairs written by one helper call today become separate calls. This is a **code change and is not made.**
- After both rulings the scanner should find **no** conditional identifier and **no** variable at `audit.record` or `outbox.enqueue`; the expected result of the scan of section 8.3 is then 0 variable and 0 conditional call sites.

### 8.4 Findings that bear on the tests
1. **Rule 5 (payload valid against JSON Schema) is not a static check.** The AST scan sees an object literal, not the value that arrives. It can check that the **keys** written at the call site match the schema, where the payload is an object literal. A check of values needs a **run**: a test that goes through the two ports and validates what is emitted, or a validating wrapper in the port. Coverage then depends on the tests that make the code emit.
2. **A JSON Schema 2020-12 validator and a YAML parser are needed as dependencies.** Whether the repository already lists them as dependencies (and not only as indirect ones) I did **not check**. Adding a dependency is a code change and needs permission.
3. **"Compatibility and version rules" are not defined.** What counts as a compatible change of a payload (adding an optional key, removing a key, tightening a type) and how versions are named are **policy values; none is set here.**
4. **The outbox is at-least-once**, so a consumer may see an event twice; an envelope field for an event id is a design point of the schema, not chosen.
5. **No schema exists today** for the 120 names of sections 5.3 and 6; rule 1 ("every entry has its schema") cannot pass until each is written. That is a task of its own and it is a review per name.

## 9. What is not decided or not known
- Whether a domain event name equals a topic name (section 1).
- The names and kind of the late-success items (5.2).
- The YAML layout, the file path and the versioning scheme (section 8).
- The scope of "all producer call sites": other producers than the two ports (for example a direct insert from a job) were **not searched for** beyond the two methods above.
