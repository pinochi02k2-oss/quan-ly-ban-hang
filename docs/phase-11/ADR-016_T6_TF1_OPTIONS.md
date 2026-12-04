# ADR-016: founder decisions of 2026-12-04 (round 4) and the options for T-6 and TF-1

## A. Decisions recorded (as given by the founder in chat, 2026-12-04)
1. **11.A: ACCEPT**, within the scope of the documentation and design of ADR-016 only. It does not accept an implementation or approve the remaining mechanisms.
2. **Remaining mechanisms: ACCEPT the principle** that a mechanism without a design must be designed, and one without enough evidence must be proven. Code that exists does not mean the work is done.
3. **T-6:** the whole `orders` table is **not** assumed to be content. Make an allowlist per column, separating business content from metadata. The list of columns is **not fixed** until it is checked against the schema and the definition of T-6.
4. **TF-1:** a verified late success must not be lost, and an old result must not overwrite the state of a newer send. The name of the final status is **not fixed** until the state machine and the options are checked.
5. **R evidence: NO.** R is not cited in ADR-016 as accepted evidence. It may be considered only after the evidence meets the acceptance conditions and the founder decides separately.

These decisions do not give any right to edit code, a database or a migration, or to commit or push beyond what was already approved. ADR-016 is still **Proposed**; Phase 11 implementation has not started.

## B. What I read, and what I did not
Read: ADR-016 §3 (the two counters, R-01, R-02) and §6; `0014_orders.sql`; `0027_carrier_results.sql`; `pg-carrier-result.repository.ts` (`record`, `lease`, `restart`); `submit-approved-item.ts` (the claim and the outcome). **Nothing was run, and TF-1 was not reproduced by any test.** A search of the migrations (`ADD COLUMN` on `orders`) found no later column, so I take the table as it is in `0014`, but I did not read every migration in full.

## C. T-6: which `orders` columns are "content"

### C.1 Definition used by ADR-016 today
"Content" is what the export snapshot freezes: when it changes, a decision made on an older snapshot is no longer valid (`content_version` moves; ADR-016 D1.1). A column is **metadata** when changing it does not change what was approved or sent.

### C.2 The 22 columns of `orders` (migration 0014), with a proposed class
| Column | Proposed | Why, and the open question |
|---|---|---|
| `ship_address_enc` | content | the frozen recipient, phone, address line and codes |
| `ship_address_id` | content | which saved address the snapshot came from |
| `ship_province_code`, `ship_ward_code` | content | sent to the carrier |
| `ship_phone_hmac` | content (see Q3) | lookup value derived from the phone; an erasure sets it to NULL (round 2) |
| `shipping_fee`, `order_discount` | content | change the money |
| `notes` | content | founder decision OPEN-4 |
| `status` → `CANCELLED` | content | cancellation |
| `status` `DRAFT` → `CONFIRMED` | **metadata** | ADR-016 D1.1 |
| `cancel_reason`, `cancelled_at` | metadata, moves with the cancellation | change together with `CANCELLED`, a CHECK ties them |
| `exception_codes` | metadata (see Q2) | ADR-016 says code never writes it; O-07 may open exceptions by policy |
| `version`, `updated_at` | metadata | the aggregate version and a timestamp |
| `customer_id` | **Q1** | no path in the write-path table (R-01) changes it, so it is never edited today |
| `livestream_id` | **Q1** | same |
| `source`, `source_ref` | **Q1** | idempotency identity of the order; never edited today |
| `id`, `tenant_id`, `created_by`, `created_at` | identity, not content | |

Order **lines** (`order_items`: `variant_id`, `sku`, `product_name`, `quantity`, `unit_price`, `line_discount`, `status`, `source_comment_id`) are content as a whole by ADR-016; their classification by column is the same exercise and is not decided here.

### C.3 Questions for the founder (T-6)
- **Q1.** `customer_id`, `livestream_id`, `source`, `source_ref` are never edited by any path today. Treat them as **immutable after creation** (a trigger refuses any change), or as content? Immutable is the stricter and simpler reading; content would let a later feature move an order between customers and invalidate approvals.
- **Q2.** `exception_codes`: metadata, or content when an exception is policy-driven (O-07)? Today nothing writes it.
- **Q3.** `ship_phone_hmac`: content (it moves with the phone) or metadata (an index only)? An erasure sets it to NULL after the order is finalized (round 2), so it must not be locked then.

### C.4 Options for how the list is enforced
| Option | How | Consequence |
|---|---|---|
| **T6-A** (proposed) | An explicit list of content columns and an explicit list of metadata columns, in one place; a catalog test fails when a column of `orders` is in neither list. No column is content or metadata by default | A new column forces a decision at the moment it is added; no silent miss. It is the same discipline as the RLS test classification of CLAUDE.md |
| T6-B | Only a list of content columns; every other column is metadata by default | A new content column added later is not frozen unless someone remembers; this is the silent miss that the founder's decision wants to avoid |
| T6-C | Every column except a short metadata list is content | This is the "whole table is content" reading the founder declined; changes of harmless columns would invalidate approvals |

**Consequence of any option:** the database trigger of R-02 (`content_version` owned by the database) compares only the content columns, so the list is also the list that the trigger tests. It needs a migration (blocked behind the held `0040`, see round 3) and its own proof (CV-11 to CV-15). The list must be fixed before that trigger is designed.

## D. TF-1: a late success must not be lost, and a stale result must not overwrite a newer send

### D.1 What the code does today (read, not run)
- `record()` updates the row **by `id` only**: no check of who holds the lease, of the attempt, or of the current status. It also sets `waybill = coalesce(new, old)` and `lease_until = NULL`.
- The trigger `carrier_batch_results_guard` refuses leaving `SUCCEEDED` or `FAILED_FINAL`, and allows every other change, **including `SUCCEEDED` → `SUCCEEDED` with another waybill or `cod_accepted`**.
- The lease is 2 minutes. A `REQUESTING` row whose lease expired is looked up (`submit-approved-item.ts` line 66); a lookup `ABSENT` makes it `FAILED_RETRYABLE`; `restart()` then sends again (`attempts + 1`).
- **Sequence that loses data:** worker A's create call hangs past 2 minutes; worker B looks up (ABSENT), the row becomes `FAILED_RETRYABLE`, B restarts and sends; A's success then arrives. Case 1: A writes after B's restart, so A's result overwrites the row of the newer send. Case 2: B has already recorded `SUCCEEDED`, then A's different success is refused by the trigger and **rolled back, so A's waybill is recorded nowhere**, although a second parcel may exist at the carrier.
- Not shown by a test. How often this happens is not known.

### D.2 Status machine today (database)
`REQUESTING`, `SUCCEEDED` (final), `FAILED_RETRYABLE`, `FAILED_FINAL` (final), `UNKNOWN_NEEDS_RECONCILIATION`, `MANUAL_RECONCILIATION`. `waybill` is not null if and only if the status is `SUCCEEDED`. `exception_code` accepts only `CARRIER_COD_MISMATCH`.

### D.3 Options
| Option | What changes | Late success kept as | Stale result overwrites a newer send? | Needs a migration |
|---|---|---|---|---|
| **TF1-A: fencing counter and an evidence table** | A counter raised at every claim and every restart; `record()` applies only if the counter still matches; a result with an old counter is written to a new append-only table of late results (waybill, COD, the counter, the time) and the row is left as it is | queryable evidence, linked to the row | **No** | **Yes** (a column, a table, a trigger rule) |
| **TF1-B: conditional write plus the audit log** | `record()` applies only when the row's `attempts` and `status` are the ones the writer read; otherwise the result is not applied and an audit record carries the late result. A late success moves a row that is not final to `MANUAL_RECONCILIATION` with `last_error_code = 'LATE_SUCCESS'` | audit log (append-only, hash-chained) and the row's error code; the waybill is **not** on the row (the table forbids it outside `SUCCEEDED`) | **No** for restarts. Lookups do not raise `attempts`, so two lookups of the same row cannot be told apart | **No** |
| **TF1-C: verify, then let a verified success win** | Before recording any outcome the writer does a lookup by client code; a `FOUND` answer makes the row `SUCCEEDED` from any non-final state (allowed today). A second, different waybill for one export item is made impossible by a database rule that forbids changing a `SUCCEEDED` row | the row itself (`SUCCEEDED`, with the verified waybill) | **No**, because the verified success wins | **Yes** (the rule on `SUCCEEDED`) |

### D.4 Hard facts that bound the options
1. The case "a second, different success arrives for an item already `SUCCEEDED`" has **no representation** in today's schema: the row cannot leave `SUCCEEDED`, `waybill` cannot be stored outside it, and `exception_code` accepts one value. Without a migration it can only go to the audit log. That is TF1-B.
2. A migration cannot reach any database before the held `0040` is reviewed and approved (founder decision of round 3: the order is kept). TF1-A and TF1-C are therefore blocked until then; TF1-B is not.
3. A fencing counter protects LSC's record only. It does not stop an old request from reaching the carrier (ADR-016 E-4).
4. Only the simulator exists as a carrier adapter (Phase 8.7 needs a sandbox account). Whether a real carrier "ABSENT" proves absence is O-09, open.

### D.5 The name of the final status (not fixed)
Candidates, none chosen: keep `MANUAL_RECONCILIATION` with a reason code (no migration); a new status for a late success under review (a CHECK change, so a migration); or no new status, with the late result in the evidence table (TF1-A). The name follows the option, so decide the option first.

### D.6 Questions for the founder (TF-1)
- **Q4.** Which option: TF1-A, TF1-B, TF1-C, or TF1-B now and A or C after `0040`?
- **Q5.** When a late success arrives for an item that already has a different successful waybill, who acts: an operator who cancels one parcel at the carrier (needs an operator task and a rule), or the system alone? (The system cannot cancel at a carrier today.)
- **Q6.** Should a verified late success on a row that has been restarted (a new send in flight) be accepted at once (TF1-C) or held for an operator (TF1-B)?

## E. What these options do not decide
They do not select a mechanism, edit code or a migration, and they are not tested. T-6 and TF-1 stay open until the founder answers Q1 to Q6.
