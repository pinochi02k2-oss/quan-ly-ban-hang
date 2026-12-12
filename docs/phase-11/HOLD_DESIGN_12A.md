# Durable reconciliation hold: design for 12b and 12c (package 12a)

Status: **Proposed**; the founder accepted the recommendations of §8 points 1, 4, 5 and 7 on 2026-12-12 ("Duyệt theo đề xuất"): see §8a. Names and the rest stay proposals until 12b. Design only: no migration, no code, no test was added by this package.
Date: 2026-12-12. Source of the requirement: `ADR-016_T6_TF1_OPTIONS.md` §AX (decision Y4, acceptance conditions HD-1 … HD-8), ADR-016 amendment of 2026-12-07 (A-5, A-6: the hold resolution `shipment_hold_resolve`), TEST_STRATEGY rows STP-01 and STP-05 (the second rows of the gate that need it).

**Marking.** Only Q1–Q4 below are founder decisions. Everything else in this document (names, positions of checks, trigger scope, the absence-of-row form of CLEAR, event and audit names, who may open a hold) is a **proposal** and is listed in §8 where it needs a decision.

Founder decisions that bound this design (plan of 2026-12-12, Q1–Q4, all as recommended):
- Q1: this package is the design; 12b builds the hold (migration, gate, trigger); 12c builds the resolution use case.
- Q2: the "logical order" is `orders.id`. Merging orders is handled in a later package (see §8, open point 1).
- Q3: a database trigger refuses a new carrier result row for an order whose hold is `OPEN`.
- Q4: one row per order holds the current state, with an event table beside it for the history; `RESOLVED` may return to `OPEN`.

**Built in 12b** (migration 0052, `OpenOrderHold`, the gate in `SubmitApprovedItem`, tests `order-hold.test.ts`): sections 3 (tables and guard), 4 (the opener, internal), 5 (code gate and both triggers), 7 (opener lock order) and the HD-1 … HD-8 tests. **Notes:** in the submission the hold row is read right after the order lock (order, hold, carrier rows) and acted on only on the create/restart path; the opener reads it `FOR UPDATE`; an import or File B start under a hold fails with the trigger's database error until 12c maps it. **Not built:** the permission, the report route and the ADR amendment (12c), the resolution (12d), the order lock in the lookup, File B and resolution paths (needed only when a path opens a hold), the merge guard (no merge use case exists in the code today).

## 1. What the hold is for

Migration 0041 allows at most one live carrier row per order (every status except `FAILED_FINAL`). A second waybill for an order can therefore exist only after the earlier row has been closed as `FAILED_FINAL` (which needs a verified absence, R-12) and a new live row has been created, while the carrier in fact had created the earlier order after all, or LSC was wrong about its absence. The proof of that arrives later from outside LSC. That is what this document calls a **hold-opening late success**: evidence of a waybill, from the carrier or from a person, for an order that has, or may get, another live waybill. (Not to be confused with the `late` flag of `ResolveCarrierOutcome` / the File B completion, which means only that the approval is no longer effective, OD-7.)

**Honest limit found by this review:** with today's rules no existing code path can *observe* such evidence by itself. A lookup runs only on `UNKNOWN` rows (live by definition), a `FOUND` resolution acts only on a live `MANUAL_*` row, a `FAILED_FINAL` row cannot carry a waybill (CHECK), each row has its own client order code, and the File B import refuses an order that already has another live row. So the detection event has to be **added**; §4 lists the candidates and the decision it needs.

Without a hold, after a late success LSC could create another waybill for the same order at the same or another carrier: two parcels, two COD collections. The hold stops every call that could create a waybill for that order until a person with the right role has decided, with evidence.

## 2. Inventory of the paths (HD-3 needs "every creating or retrying path")

Found by reading the code at origin `main` (2026-12-12):

| # | Path | Where it can create a waybill | Notes |
|---|---|---|---|
| P1 | `SubmitApprovedItem`, mode `CREATE` | `plan.adapter.createOrder` (`submit-approved-item.ts`, the only caller of `CarrierAdapter.createOrder`, enforced by a lint rule) | the single funnel for the API channel |
| P2 | `ProcessDispatchItem` (`carrier.submit_item`) | calls P1 | covers the first dispatch and the retry of failed items |
| P3 | `RunDueLookups` / `SubmitApprovedItem.lookup` | **no creation**: a lookup only reads the carrier | stays allowed under a hold (it is how evidence is found) |
| P4 | File B result import (`ImportCarrierResults`) and the placeholder start | **no carrier call**; they insert rows (`insertImported`, `insertPlaceholder`); `completePlaceholder` is an UPDATE of an existing row | the INSERT trigger of §5.2 covers the inserts; the completion of an existing placeholder is deliberately not blocked |
| P5 | `ResolveCarrierOutcome` (FOUND / CONFIRMED_ABSENT) | **no carrier call**; settles an existing row | not a detection source today (no second live row can exist); stays allowed under a hold |
| P6 | The shipper follow-up and tracking | no creation | the follow-up sends a message to the carrier (`requestFollowUp`); it creates no waybill |

Conclusion: **one code funnel (P1) plus three row-writing paths (P4)**. The code check goes in `SubmitApprovedItem.plan` (covers P1 and P2); the database triggers cover P4's inserts, the restart into `REQUESTING` and any path added later. A test per path (HD-3): P1 through the dispatch route, P1 through the retry route (restart into `REQUESTING`, covered by the code check and the UPDATE trigger), P4 start of a new placeholder, P4 import of a new imported row; and the negative tests that a lookup, a resolution and a completion of an existing placeholder still work under a hold.

## 3. Storage

### 3.1 `order_holds` (one row per order, current state)

| Column | Meaning |
|---|---|
| `tenant_id`, `order_id` | key: `UNIQUE (tenant_id, order_id)`, `UNIQUE (tenant_id, id)`, composite FK to `orders` |
| `state` | `OPEN` or `RESOLVED`. **`CLEAR` as the absence of a row is a proposal** (HD-1 and AX.3 point 3 say a durable row holds `CLEAR`, `OPEN` or `RESOLVED`; the options document left this open; §8 point 7). It avoids a backfill and a row per order. The unique key makes "at most one hold row per order" a database fact. `RESOLVED` releases exactly like `CLEAR` |
| `opened_at`, `opened_event_id` | the first or latest opening, and the event that caused it |
| `resolved_at`, `resolved_by`, `resolution_id` | set only with a resolution (§4) |
| `case_no` | counter of cases for this order (1, 2, …) |

### 3.2 `order_hold_events` (append-only history)

One row per event: `OPENED` (with the evidence: both waybills when known, the carrier codes, the time of detection, the source path P3/P4/P5, the result row ids), `RESOLVED` (with the resolution), `REOPENED` (a new late success after `RESOLVED`). Evidence is stored as a structured `detail jsonb` and references (`result_id`s, stored file keys), never as a scan of the audit log (HD-4). This is the "cases table" the options document calls IX-3, scoped to holds; the larger late-results table of IX-3 stays a separate decision.

### 3.3 Transitions (decision Q4)

```
(no row = CLEAR) --late success--> OPEN --resolution--> RESOLVED --new late success--> OPEN (REOPENED, case_no + 1)
```
- `OPEN -> RESOLVED` only through the resolution use case (§6), with evidence and the step-up of A-6. No timer, no retry, no other path (HD-5). Enforcement (proposal): the `RESOLVED` event row holds the decision, the reason, the evidence file key and hash, the resolver and the step-up time step; a trigger refuses `state = 'RESOLVED'` unless a `RESOLVED` event of the same case exists with those fields, and refuses the resolver equal to the requester or opener (A-5). Grants: `lsc_app` may update only `state`, `resolved_*`, `case_no`, `opened_*` (clearing `resolved_*` on a reopening is part of the same update). Guard errors use code `23000`, like the repository's other guards.
- `RESOLVED -> OPEN` is allowed (a new late success). `RESOLVED -> RESOLVED`, `OPEN -> OPEN` are refused (an open case takes new evidence as an event of the same case, not a new row).
- No `DELETE`, no `TRUNCATE` for the application role.

## 4. Opening the hold (HD-2)

The late-success evidence and the move to `OPEN` are written **in one transaction**: the event row, the hold row (insert or update), the audit record and an outbox event (proposed names: `order.hold_opened`, audit action `order.hold_opened`). The opener first takes the order `FOR UPDATE` (§7), then the hold row.

**Who or what observes the evidence is not settled, and is a decision for the founder (§8 point 4).** Candidates, none of which exists today:
- A. A person reports it: a use case `ReportLateSuccess` (waybill, carrier, evidence file, reason) callable by an authorised member. Needs a permission (the existing `shipments.reconciliation.*` permissions are for resolving, not for opening; a new permission is a proposal and would need an ADR amendment).
- B. A lookup of a `FAILED_FINAL` row by its client order code that finds a waybill (today lookups are scheduled only for `UNKNOWN` rows; this would be a new, rare, scheduled or manual lookup).
- C. The tracking feed or a webhook naming a waybill that belongs to no LSC row but to the same client order code or order (not designed).
12b would build the opening primitive (one internal use case, used by all three) and the gate; A is the smallest first source and is recommended; B and C come later.

In-flight case (HD-6): a submission that was already sent before the hold exists keeps its result row; the event records both waybills and the time of detection and marks a **duplicate risk**. The database cannot recall a sent request; it only keeps the evidence.

## 5. Enforcement (proposal)

### 5.1 In code
`SubmitApprovedItem.plan`: the hold is read **only on the path that can create or resend**, i.e. after the existing-row branches that return or look up (after the `LOOKUP` branch at its lines 96–101), right before the `CREATE` insert and the restart of a `FAILED_RETRYABLE` row. A lookup, a report of an existing row and the resolution stay allowed under a hold: they are how evidence is found. The read is one row by `(tenant_id, order_id)` `FOR SHARE`; it never reads the audit log (HD-4). `OPEN` -> refuse with `ORDER_HOLD_OPEN` (an audited refusal, no `REQUESTING` row, no carrier call). A refused item keeps its state; its retry is refused too until the resolution.

### 5.2 In the database (decision Q3, scope proposed)
- A `BEFORE INSERT` trigger on `carrier_batch_results` refuses a new row for an order whose hold is `OPEN` (code `23000`). It covers `insertRequesting`, `insertImported` and `insertPlaceholder`.
- A `BEFORE UPDATE` trigger refuses the transition of an existing row **into `REQUESTING`** (the restart of `FAILED_RETRYABLE`, the only UPDATE that can lead to a new carrier call) while the hold is `OPEN`.
- **Not blocked:** `completePlaceholder` (a person completing an existing File B placeholder), the lookup, the resolution and the marker updates. Blocking them would trap the evidence the hold exists to collect.
- Blocking a **new** File B placeholder start or a new imported row (the INSERT trigger) goes beyond HD-3's wording ("no carrier call"): it is a choice, recommended because an imported waybill is also a waybill (§8 point 5).
- The trigger reads the hold row; with no hold row it does nothing, so the guarantee against a race comes from the order lock of §7, not from the trigger.
- The trigger function is a new function: it must be added to the inventory of `function-privileges.test.ts` (not executable by the application role directly, 0039-style) and to the temp-shadowing list; the table needs its RLS classification.
- A negative control (HD-8): a mutation test removes the check and the trigger and each test of §9 must then fail; the same tests run against the code before 12b are expected to fail for the missing behaviour.

## 6. The resolution (outline; built in 12d, see ADR-016 amendment of 2026-12-12, H-6)

> Built in 12d: the step-up target type is `order` (not `shipment`), the decisions are `EXTRA_WAYBILL_CANCELLED` and `NO_DUPLICATE`, and `GET /orders/:id/hold` shows the hold and its events. The text below is the original outline.

`ResolveHold` (permission `shipments.reconciliation.resolve`, role `carrier_reconciliation_resolver`, protected action `shipment_hold_resolve`): the same conditions as `ResolveCarrierOutcome` (A-5: the resolver differs from the File B starter, the dispatch requesters, the result's creator and the reconciliation requester; O-21 re-check of the role under the shared role lock; O-17 eligibility; step-up TOTP with the challenge bound to the order). Input: the decision (which waybill stays, whether the other must be cancelled at the carrier by a person), a reason and evidence (a stored file, 2 MB, as in 11.B.9). Writes: the `RESOLVED` event, the hold update, the audit and an outbox event, in one transaction. `shipments.reconciliation.read_evidence` gives read access to the evidence. Idempotency-Key replay and the new-key rule are the same as STP-05 for the other two actions.

## 7. Lock order (HD-7)

Round 27 order: challenge, users, role lock, tenant_members, batch/version, policy head, **orders by id**, carrier rows by id, audit last. The hold row is a child of the order: **after the order, before the carrier rows**.

**Today only P1 takes the order lock** (`lockOrderShared`, 11.B.10); the lookup (P3), the File B start and import (P4) and the resolution (P5) lock the version and then their rows, and none locks the order (checked in `resolution.ts`, `file-b-start.ts`, `result-import.ts`, `lookups.ts`). Order creation and some payment and edit paths take `orders FOR UPDATE`.

**The race (HD-6).** With "no row = CLEAR" the hold row cannot be the thing P1 and the opener serialise on. They serialise on the **order**: P1 holds the order `FOR SHARE` until its REQUESTING row commits (11.B.10); the opener takes the order **`FOR UPDATE`**, which conflicts. So either P1 committed first (the opener then sees the live row and records the in-flight duplicate risk) or the opener committed first (P1 then reads `OPEN` and stops): no third outcome. P1 reads the hold row `FOR SHARE` after the order lock (§5.1).

**Consequences for 12b (to be proved by the tests of §9):**
- the opener takes: version (if it has one) -> order `FOR UPDATE` -> hold row `FOR UPDATE` -> result rows -> audit;
- P3 (`lookupDue`, `carry`) currently locks the carrier row `FOR UPDATE` first, and the order is not locked: it has to be restructured to version -> order `FOR SHARE` -> row if it is to open a hold (as `resolution.ts` already reads the row, locks the version, then locks the row);
- no path takes the hold row and then the order, or a result row and then the order;
- the order paths that take `orders FOR UPDATE` and later a version are not shown here to be consistent with version-then-order; HD-7 requires a forced-interleaving test against a payment, an edit, a File B start and a resolution, not an argument.

## 8. Open points (proposals not decided by this package, and gaps)

1. **Merging orders.** If an order is merged into another (the consolidation proposals of the export specification), a hold on the first should apply to the second. Not stated anywhere; not built. Proposal: refuse a merge of an order with an `OPEN` hold (a code check in the merge use case). Not decided.
2. **Several carriers.** The hold is keyed by the order, so it blocks every carrier (HD-3). Cancelling the unwanted waybill at the carrier is a human action recorded in the resolution; automatic cancellation is out of scope.
3. **Backfill.** None is needed with "no row = CLEAR".
4. **Who or what opens the hold (§4).** The candidates A, B, C and the permission for A are undecided. Recommended: A first, with a new permission added by an ADR amendment.
5. **Trigger scope (§5.2).** Whether the INSERT trigger also refuses a new File B placeholder or imported row (recommended: yes) goes beyond HD-3's "carrier call".
6. **Detection in the tracking feed** (candidate C) is not designed.
7. **`CLEAR` as the absence of a row** departs from HD-1's wording; recommended, not decided.
8. **Web:** the work list of open holds and the evidence screen come after 12c. **ONE-30** is separate.
9. **Names** of tables, columns, events, audit actions and permissions in this document are proposals.

## 8a. Founder decisions of 2026-12-12 on §8 (recommendations accepted as written)
- Point 4: a person reports the late success (candidate A); opening a hold needs a **new permission**, added by an ADR-016 amendment in 12b (name proposed there; not `shipments.reconciliation.*`). Candidates B and C come later.
- Point 5: the INSERT trigger also refuses a new File B placeholder and a new imported row while the hold is `OPEN`.
- Point 7: `CLEAR` is the absence of a row.
- Point 1: a merge of an order with an `OPEN` hold is refused.
- Not decided yet: the exact permission name and role, and whether the report may be made by the starter or requester of the duplicate (separation of duties for the opener): to be proposed in the 12b plan.

## 9. Tests to write in 12b and 12c (HD and STP rows)

| Test | Package |
|---|---|
| HD-1: the hold row is keyed by order, independent of the order version and of the export version; a new version of the same order does not bypass it | 12b |
| HD-2: the evidence, the hold row, the event, the audit and the outbox event commit together; one failing write leaves none | 12b |
| HD-3: one test per path of §2 (P1 dispatch, P1 retry, P4 placeholder start, P4 import): refused under `OPEN`; changing the carrier or the version does not bypass (P1 tests); and the negative tests: a lookup, a resolution and the completion of an existing placeholder still work | 12b |
| HD-4: the lock does not read `audit_logs` (the table is made unreadable in the test and the gate still decides) | 12b |
| HD-5: `RESOLVED` only through the use case with evidence; a timer, a retry and a plain update are refused by the trigger | 12b / 12c |
| HD-6: a submission racing the opening, forced both ways with `pg_locks`; the in-flight case keeps both waybills | 12b |
| HD-7: lock order proven (a forced interleaving with a payment, an edit and a File B start) | 12b |
| HD-8: each test fails on today's code (the tests are run first against the code before 12b) and fails again when the check or the trigger is removed (two mutations) | 12b |
| STP-01 / STP-05 for `shipment_hold_resolve`: without a challenge, code, with a wrong code, expired, consumed, replay and new key | 12c |
| A-5 separation of duties for the hold resolution; ROL tests for the resolver role at action time | 12c |

## 10. What this package does not do
No migration, no code, no test, no new permission (the resolve and read-evidence names exist in `permissions.ts` and migration 0042; a permission to open a hold, if chosen, does not exist). The R-13 switch stays off.
