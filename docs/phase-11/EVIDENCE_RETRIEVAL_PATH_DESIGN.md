# Evidence retrieval path for late-success and external-cancellation evidence (design draft, 2026-12-04)

**Status.** A **design draft** for the founder's review (round 9, order of work: third). It gathers sections J, O and P of [ADR-016_T6_TF1_OPTIONS.md](ADR-016_T6_TF1_OPTIONS.md) into one design of how the evidence is **recorded, linked, retrieved and authorised**, with the conditions the founder set (L3, L4, L5, R1, R3, R4). **TF1-B is not to be implemented** until this path and its indexes are designed, completed and verified (R1). Nothing here is built, run or approved. No index, migration, permission or code is created.

> **Update (2026-12-05).** Sections 4.2 (RT-3), 6 and 7 below were written before the founder's decision of a **durable reconciliation hold** (Round 13 of the options document). Where they say that eligibility and the work list are derived from audit events, or that the case of two successful waybills has no marker, **section 11 supersedes them.** Sections 2, 3, 4.3 (the index proposals) and 5 stand, with the corrections of section 11.

## 1. What the path has to serve
1. A **late success** of an old send is kept as evidence and never overwrites a newer send or changes a `SUCCEEDED` waybill (TF-1, Q4, Q6).
2. Staff doing a reconciliation can find the evidence **of one order or one carrier result** without reading the whole audit log.
3. When two successful waybills exist, **both** are kept, with the staff actions that followed (Q5): reported, reference recorded, and (only with a verified adapter) confirmed.
4. Every read is audited, tenant-limited and minimal (L4).

## 2. Recording (what is written, in one transaction)
| # | Rule |
|---|---|
| RC-1 | A result of an old send never changes the row of a newer send and never changes a `SUCCEEDED` row (waybill, `cod_accepted`). Application guard until a migration can protect it in the database |
| RC-2 | The late-result branch **does not raise**: a conditional `UPDATE` that may touch no row, then the audit insert, then commit. Today a raised error from the `SUCCEEDED` trigger rolls the audit record back with the data |
| RC-3 | One audit event per late result, with at least: carrier-result id, export item id, order id, approval item id, carrier, `client_order_code`, the late `waybill`, `cod_accepted`, `cod_sent`, the attempt of the writer, the attempt and status of the row when the write was refused, whether it came from the create answer or a lookup, the time, and the waybill on the row if any |
| RC-5 | A grade of evidence on each late-success event: `CARRIER_ANSWER`, `CARRIER_LOOKUP`, `OPERATOR_STATEMENT` (staff report, not verified). The founder's evidence levels for external cancellation (`STAFF_ATTESTED`, `CARRIER_REFERENCE_ONLY`, `CARRIER_VERIFIED`) are a different field on a different event family |
| RC-7 | A late success that meets a **non-final** row moves it to `MANUAL_RECONCILIATION` with `last_error_code = 'LATE_SUCCESS'` (a reason code for the cause only, accepted by the founder) |
| RC-8 | If the audit insert itself fails the transaction rolls back and nothing is recorded. The recovery rests on the carrier: `client_order_code` is fixed per export item and a later lookup by that code can find the parcel again, **where the adapter supports it**; otherwise it is not recoverable. A known limit, not solved |
Event names: the three external-cancellation names are official ([EVENT_CATALOG.md](../EVENT_CATALOG.md) §5). The names of the late-success events are **not chosen** (catalog §6); RC-4 of the options document only proposed `shipping.late_success_recorded`.

## 3. Linking
Every event carries the same keys: carrier-result id (also the audit `entity_id`), export item id, order id, approval item id, `client_order_code`, waybill, and for a second success the `related_waybill` of the first. An operator event names the evidence events it relies on by their audit `id` (unique; audit rows are immutable, so the link stays valid). The database cannot enforce the link (it lives in jsonb); the use case and a test must.

## 4. Retrieval
### 4.1 What the schema gives (read, not run)
- `audit_logs`: primary key `(tenant_id, seq)`; row-level security `tenant_isolation`; `lsc_app` has only `SELECT` and `INSERT`; `seq` is gap-free per tenant; `occurred_at` is set under the append lock. **No other index** (a search of every migration).
- `carrier_batch_results`: unique indexes on the export item, the client code, the waybill and one `SUCCEEDED` per item. No index on `status`.
- The existing endpoint `GET /audit-logs` lists by `seq` (`afterSeq`, `limit` up to 500) under `audit.read`, with no filter.

### 4.2 The queries
| Id | Query | Limits | Condition of L5 |
|---|---|---|---|
| RT-1 | Events of **one carrier result** (or one order) for the actions of the family, ordered by `seq`, with `seq > :after` and `LIMIT :n` (keyset paging) | tenant by row-level security and by the `tenant_id` predicate; identity by `entity_id`; stable order by `seq`; bounded page | **Not met in general with the primary key alone**: the filter on `entity_id` and the action is a scan of the tenant's log from the lower bound |
| RT-3 | The work list: rows of `carrier_batch_results` in `MANUAL_RECONCILIATION`, then RT-1 per row | the list is the set of rows, a scan of the tenant's rows (no `status` index) | the list **omits the two-successful-waybill case**, because that row stays `SUCCEEDED` and has no marker |

Lower bound for RT-1 without an index: the carrier row has `created_at`; `occurred_at` follows `seq`, so the first relevant `seq` can be found by a binary search on the primary key. **The scan still covers every event since the row was created**; for an old row that is close to the whole log. This is a bound, not a guarantee. The founder's L5 says: if the schema cannot meet the condition, stop, report and propose an index; none is created.

### 4.3 Index proposal (nothing created; blocked behind `0040` for any migration)
| Option | Index | Effect | Cost and risk |
|---|---|---|---|
| IX-1 | `(tenant_id, entity_type, entity_id, seq)` on `audit_logs` | RT-1 reads only the events of one entity, in order, paged by `seq` | an index write on **every** audit insert of every tenant |
| **IX-2** (accepted by the founder as the first step) | the same index, **partial**, `WHERE action LIKE 'shipping.%'` (or only the actions of this family) | smaller; written only when the action matches | serves this use only; the predicate must be fixed when the catalog fixes the names |
| IX-3 (after `0040`, the target) | no audit index; an append-only table of cases and results (tenant row security, `UNIQUE (tenant_id, id)`, composite foreign keys, grants, test classification) written with the audit event | a row marks each case, so the work list is complete and the two-waybill case has a home | a new tenant table; needs the founder's separate approval after `0040` |
Constraints common to IX-1 and IX-2: the migration runner executes each migration **in one transaction**, so `CREATE INDEX CONCURRENTLY` is not available, and a plain `CREATE INDEX` blocks every insert into `audit_logs` while it is built (all tenants). The cost on a small table is negligible and on a large one is a risk; to be measured by the founder's decision at that time, not assumed.
Order decided by the founder: **IX-2 first, IX-3 after `0040` is resolved**; if IX-2's migration is blocked by `0040`, it waits. Both need a migration numbered after `0040` (no gaps, ADR-018).

### 4.4 Verification plan for the index (not run)
A synthetic dataset of audit rows of the size the founder names for one tenant, with `EXPLAIN (ANALYZE, BUFFERS)` of RT-1 before and after, showing an index scan on the new index and a bounded number of buffers independent of the log size; a second tenant's rows present to show isolation; a stable order across pages; a negative control (the same query without the index scans). The size to test is **a policy value the design does not set**.

## 5. Authorization
| Action | Permission | Notes |
|---|---|---|
| Write the late-success evidence | none: the system (worker) writes | how the audit port records a system actor was not read (whether `actorUserId` may be null) |
| Read the evidence | `shipments.reconciliation.read_evidence` (founder, L4) | separate from the write permission; does not imply it; every read is audited; tenant-limited; minimal data; **no TOTP for the ordinary read** unless the general security policy already requires it |
| Record the external-cancellation events | `shipments.reconciliation.record_external_cancellation` (founder, L1, L2) | **privileged and step-up (O-22)**; inactive until O-22 is implemented and verified |
| Read the whole log | `audit.read` | unchanged; not needed for reconciliation |
The two new permissions are rows of `permissions` (code pattern `^[a-z]+(\.[a-z_]+)+$`, both pass) inserted by a migration, with `PERMISSIONS` and `rbac.test.ts` kept equal. Both wait for `0040`.
**Minimum data (L4):** the read returns a fixed set: waybill, COD figures, attempt numbers, times, evidence grade or level, the keys of section 3, and the staff user id for an operator event. It does not return the raw `data` or any personal data of the recipient.
**Audited read:** the read use case writes an audit event (action not named; names follow the Event Catalog). A read that inserts takes the per-tenant audit lock until the end of its transaction, so it writes its audit event last and stays short.

## 6. Eligibility to record an external cancellation (L3), as design
All five conditions are checked **inside the writing transaction**, not from state loaded by the screen:
1. the order belongs to the tenant of the actor (row-level security plus a predicate);
2. an **unhandled** late-success event exists;
3. the event links exactly to the waybill and the send under reconciliation;
4. no final result exists yet;
5. the condition still holds at the moment of writing.
Concurrency: lock the `carrier_batch_results` row `FOR UPDATE` as the mutex, re-read the evidence, then insert. It is only as good as retrieval: conditions 2 and 4 are **derived** from audit events (append-only), so they need RT-1 and are not met in general until the index exists. For the two-waybill case no row marks it (P-2), so eligibility cannot be checked cheaply until IX-3.

## 7. The provisional work list (R4)
Until the case table exists: the list is labelled **provisional**; it is built from `MANUAL_RECONCILIATION` rows and from the evidence a user can reach; it states that it **does not include** the case of two successful waybills on a `SUCCEEDED` row; it shows cases without an owner as **unowned**; it declares no SLA and no responsibility; and **no case may drop out** (a row never disappears from it while it is in `MANUAL_RECONCILIATION`). A late result that cannot be written (RC-8) is a known loss, reported as a limit. Assignment and escalation are designed after IX-3 and after real data on the people on duty exist; **nothing is assigned or timed by this design**.

## 8. Acceptance conditions for this path (to be shown before TF1-B may be built)
| # | Condition |
|---|---|
| RP-1 | RT-1 uses the new index (a plan shows an index scan on it), is bounded by the page size, and its cost does not grow with the size of the tenant's log (section 4.4) |
| RP-2 | RT-1 returns nothing of another tenant, also when the entity id is the same in two tenants (a two-tenant test) |
| RP-3 | Paging is stable: two reads of consecutive pages return no gap and no duplicate, also while new events are appended |
| RP-4 | The late-result branch commits its audit event and does not raise (TB-2) |
| RP-5 | A read by a user without `shipments.reconciliation.read_evidence` is refused; a user with it cannot record; a read writes one audit event; the data returned is the fixed set of section 5 |
| RP-6 | The work list is labelled provisional, shows unowned cases as unowned, and never drops a `MANUAL_RECONCILIATION` row (TL-1) |
| RP-7 | Negative controls: each test fails on today's code and without the index |
All unbuilt and unrun.

## 9. Dependencies and state
| Item | State |
|---|---|
| This design | draft, awaiting the founder |
| IX-2 | sequence accepted; a migration after `0040`; waits |
| IX-3 | after `0040` reviewed, approved and applied; a separate approval |
| `0040` reviewer | deferred by the founder; not reopened |
| TF1-B | **not to be implemented** |
| Permissions | wait for a migration; `record_external_cancellation` also waits for O-22 |
| R evidence | not cited |

## 10. The shift table (IX-3 follow-up), kept provisional
The founder decided (round 9, item 4) to keep the provisional task list until a shift table exists. This design **assigns no person, sets no SLA and does not call the list complete**. Assignment and escalation are to be designed **after** the case table exists and **after data about who is on duty exists**; that data is not in the repository (no shift or on-duty record was found). Nothing is designed here beyond the provisional rules of section 7.

## 11. Update after the decision of a durable reconciliation hold (2026-12-05)
**Source:** the founder's decisions of Round 13 and 14 (options document, sections AX and BJ to BL). Design only; nothing built; no table, index or migration is created.

### 11.1 What the hold is
A **durable reconciliation state in the database**, keyed by **`(tenant_id, orders.id)`** (`logical_order_id` is `orders.id`, decided), **independent of the order version** (`orders.version` is a revision of the same order). States **`CLEAR`, `OPEN`, `RESOLVED`**. Transitions decided: `CLEAR` to `OPEN` when a late success is recorded; `OPEN` to `OPEN` when evidence is added; `OPEN` to `RESOLVED` only after a valid reconciliation; `RESOLVED` to `OPEN` on a new late success or contradictory evidence. **History is never deleted and `OPEN` never goes straight back to `CLEAR`.** The hold is **not the case table**; an assignment or shift task is another mechanism that can refer to a hold.
- **The late-success evidence and the `OPEN` state are written in the same transaction**, under the same coordinating lock as every path that creates a waybill or retries.
- **The audit log is not scanned as the source of truth of the lock.**
- While `OPEN`, **every version of the order and every carrier is blocked** from creating a waybill.
- **In-flight requests** that left before the late success was detected are not claimed to be recallable by the database; their evidence is kept and the case is treated as a **duplicate-waybill risk.**

### 11.2 What this changes in sections 4 to 7
| Earlier statement | Now |
|---|---|
| 4.2, RT-3: the work list is rows in `MANUAL_RECONCILIATION`; it **omits the two-waybill case** | the work list reads **hold rows in `OPEN`**; the two-waybill case has a hold row, so it is **no longer omitted** (the list still reports itself as provisional until the shift table exists, R4 of round 9) |
| 6, eligibility: conditions 2 and 4 are **derived from audit events** and need the index | the conditions are read from **the hold row**: "an unhandled late success exists" is `OPEN`; "no final result yet" is not `RESOLVED`. **No audit scan** |
| 6, the lock: "no row marks the two-waybill case (P-2)" | **P-2 is closed for the lock**: the hold row marks it |
| 4.3, the index IX-2 is needed to **find** the case | IX-2 is still needed to **read the evidence** of an order or a carrier result (RT-1), **not** to know that a hold is open |
| IX-3 is "a case table that marks each case" | the hold marks the case; whether the **case table** (history of several cases per order) is still needed beside it, or the hold's history is enough, is **not stated** |

### 11.3 Gaps that remain (reported)
1. The hold is **a new tenant table** (or columns): a migration after `0040`.
2. **History of the transitions:** one row holds the current state only. Where the history of transitions and of the evidence lives is not stated; if it is in the audit log, reading it back needs IX-2.
3. `CLEAR` is a row for every order, or the absence of a row: not stated.
4. **The coordinating lock needs an inventory of every path** that creates a waybill or retries, taken in an order consistent with the lock order of ADR-016 (batch, version, orders); a concurrency proof is needed.
5. **A database rule** (a trigger on the insert of a carrier result that refuses while the hold is `OPEN`) would make the lock hold even if a code path forgets it: not decided.
6. **Resolving** is by `shipments.reconciliation.resolve`, a privileged permission that needs the O-22 step-up and sits in the role `carrier_reconciliation_resolver`; that role's content and `carrier_outcome_resolver` were settled by the founder's amendment of 2026-12-07 (option A, ADR-016 §3.6), which also makes the hold resolution the protected action `shipment_hold_resolve` (earlier text: BLOCKED, options document, section BJ). Reading the evidence is by `shipments.reconciliation.read_evidence`.
7. **The resolution record** must store the actor, the time, the evidence, the reason, the outcome and the **primary shipment** chosen; the primary-shipment reference and its conflicts with the structure of `shipments` are in section BL.
8. The **provisional work list** statements of section 7 (no owner shown as assigned, no SLA, no case dropped) stand.
