# O-08 plan: closing a FAILED_RETRYABLE row whose retry is refused `STALE_ITEM`

Status: **option A approved by the founder on 2026-12-17 ("duyệt phương án A"), with `APPROVAL_INVALIDATED` added to the triggers the same day; built in `phase-11/o08-close-stale-retry` (ADR-016 amendment of 2026-12-17, C-1 … C-4).** Original status: proposal, 2026-12-17. It needs the founder's decision because O-08 is an open design item of the accepted ADR-016 (§3.2, table of open items), and an answer changes the rule for when a carrier row may become FAILED_FINAL. Written by an agent; the first review in a separate context found the trigger too narrow, which this text corrects (see the Task Record).

## 1. The problem (what the code does today)
1. A row is FAILED_RETRYABLE when the send failed and **no earlier send may have been accepted** (W-1), or when an uncertain send was later proven absent (R-12, `absence_verified_at`).
2. A payment verified after that (or any order change) makes the approved item stale. **Two refusals are possible, and the common one is not `STALE_ITEM`:** (a) the worker's recheck (`MarkStaleVersions`) normally runs first, marks the version STALE and generates a successor; a retry of the old item is then refused at the approval layer as `VERSION_NOT_CURRENT` or `VERSION_NOT_SUBMITTABLE` and never reaches `stillFresh`; (b) in the window before the recheck, `stillFresh` fails and the retry is refused `STALE_ITEM` (`submit-approved-item.ts`, around line 123). Nothing is sent in either case.
3. The row is still *live* (every status except FAILED_FINAL counts in `carrier_batch_results_one_live_per_order`). So the order stays locked: a new version's item for the same order is refused `ORDER_ALREADY_SUBMITTED`. Nothing in the system closes the row. ADR-016 line 407 and the open-item table (O-08) say how it is closed "needs the R-12 lookup, then MR2, as an explicit path".
4. Gate rows ONE-13 (and, through the same window, parts of ONE-18) stay "Partly executed" because that closing path does not exist.

## 2. What the rules already allow
- The database backstop `carrier_batch_results_r12_backstop` accepts FAILED_RETRYABLE → FAILED_FINAL when the row was never marked uncertain, or when `absence_verified_at` is set. A row marked uncertain without verified absence cannot be closed (Z-1, W-2, E-1 … E-5 unchanged).
- A FAILED_RETRYABLE row that is marked uncertain and not verified is already routed to a **lookup** before the stale check (`submit-approved-item.ts`, the LOOKUP branch), so the "R-12 lookup" part of O-08 exists.
- FAILED_FINAL is final: the order is then free for a new, fresh approval, and a retry of the old item is refused.

## 3. Options
**A (recommended): the system closes the row itself, once, when a retry of its item is refused because the item can no longer be sent, and the evidence is already complete.**
- Trigger: the refusals `STALE_ITEM`, `VERSION_NOT_CURRENT` and `VERSION_NOT_SUBMITTABLE` for an item whose row exists. Not `ORDER_HOLD_OPEN` (the hold decides first and nothing is closed under it) and not a refusal of the approval itself (`ITEM_NOT_APPROVED`, invalidated): those keep their rows as today unless the founder extends the list.
- Condition, under the locks the path already holds (order `FOR SHARE`, the carrier row `FOR UPDATE`): the row is FAILED_RETRYABLE and either (i) `uncertain_at IS NULL`, or (ii) `absence_verified_at IS NOT NULL` **and no send after it** (`last_sent_at` not later than `absence_verified_at`; a resent row that went uncertain again goes to MANUAL, never here). A row that is uncertain and unverified is not closed.
- Effect: status FAILED_FINAL with error code `STALE_AFTER_FAILURE`, an audit record `shipping.retry_closed_stale` (row, item, the refusal reason), the outbox event `carrier.item_failed` that `finish()` already enqueues. Nothing settles the version here: it is already STALE or being replaced. The call still answers `REFUSED` with the original reason (nothing is sent).
- **Legacy rows:** rows written before migration 0046 carry no uncertain marker and could have had an accepted 5xx send, so (i) would wrongly accept them. The project is not deployed and holds only throwaway data, so none exists in a real database; the change must still ship with a preflight (a read-only query counting FAILED_RETRYABLE rows older than 0046 with `uncertain_at IS NULL`, expected 0) and the founder confirms that no real database holds such rows before one is used.
- Why it is safe: nothing may be at the carrier (W-1 or a verified E-1 … E-5 absence), so closing cannot create a duplicate; it removes the lock that would otherwise need a person.
- A row that is uncertain and **not** verified is not closed: it keeps its lookup path and, if the lookup cannot verify, goes MANUAL_RECONCILIATION and `ResolveCarrierOutcome` (MR2), as today.
- No migration is needed for the rule (the backstop already holds); one application change, the preflight query, and tests.

**B: leave the row and require a person (MR2) for every case.** Safest, most work for operators; the order stays locked until a resolver acts, even where nothing could exist at the carrier. It also needs a new resolution outcome ("close without an order at the carrier"), which `ResolveCarrierOutcome` does not have (FOUND and CONFIRMED_ABSENT only), so it is a larger change than A.

**C: do nothing; document the lock.** ONE-13 stays partly executed; operators fix by hand in the database, which the rules forbid.

## 4. Recommendation and what the founder decides
Option A. Decisions needed:
1. Approve A (or choose B or C).
2. Confirm that a FAILED_RETRYABLE row that was **never** marked uncertain may be closed without a lookup (W-1 says no earlier send may have been accepted).
3. Confirm the error code `STALE_AFTER_FAILURE` and that a closed row is not reopened (the existing trigger already forbids leaving FAILED_FINAL).
Because this changes a rule of the accepted ADR-016, an amendment note to ADR-016 (O-08 closed, with this text) is part of the change and **needs the founder's approval before it is written** (ADR rule of CLAUDE.md).

## 5. Tests (to add when approved)
- ONE-13, the missing branches: a verified payment after REQUESTING with the row FAILED_RETRYABLE (never uncertain) → (1) in the window: refused `STALE_ITEM`; (2) after the recheck marked the version STALE: refused `VERSION_NOT_CURRENT` or `VERSION_NOT_SUBMITTABLE`; in both: zero carrier calls, the row becomes FAILED_FINAL, the order is free, a new version's item for the order can be submitted; the same with an absence-verified row with no later send; an absence-verified row sent again and uncertain again is **not** closed; an OPEN hold refuses first and closes nothing; a row whose status is not FAILED_RETRYABLE is untouched; a refusal of the approval itself closes nothing; an uncertain unverified row is **not** closed (it is looked up, then MANUAL_RECONCILIATION when it cannot be verified); a second retry of the old item stays refused and writes nothing new; the closure is audited once.
- ONE-13, the SUCCEEDED → exception branch during a submission (already covered after the fact by `tracking.test.ts`; add the in-window case).
- A dispatch (`ProcessDispatchItem`) that gets the refusal does not retry it forever, and the stale marking after the commit still runs.
- ONE-18: unchanged except that the closure runs under the same locks (no new lock; the test of the lock order for this path is added to the STP-08 style spy test).
- A DB test that FAILED_FINAL from an uncertain, unverified row is still refused (regression for the backstop).

## 6. Risks
- A mistake in the condition would close a row whose send may exist at the carrier and free the order for a duplicate. The database backstop refuses only a row that is **marked** uncertain without verified absence; it cannot refuse an unmarked legacy row or a verified row that was sent again. The application condition (i)/(ii) and the preflight carry those cases, so they are tested, not assumed.
- Closing happens in a path that today only refuses; it must be inside the transaction that already holds the row lock, and the audit must be written in the same transaction.
- Operators may be surprised that a retry both refuses and closes: the refusal text and the audit name the reason.

## 7. Not in this plan
No change to the R-13 switch, File B rows (they can never be FAILED_FINAL, W-2), MANUAL_* rows, or the hold. No web change.
