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

---

# Round 5 (2026-12-04): the founder's decisions on T-6 and TF-1, their consequences and the acceptance conditions

**Scope stated by the founder.** These are decisions about design and policy. They do not allow running or applying a migration, changing `0040`, building option A before its migration condition is met, or editing code, staging, committing, pushing, opening a pull request or merging. **`0040` stays HELD, H1 stays HIGH and open, and `NO PUSH` stands.** This section is written in the working tree only; nothing in it was staged or committed. Anything that needs its own permission is reported first.

## F. T-6 as decided

### F.1 Decisions (as given)
- **Q1.** `customer_id`, `livestream_id`, `source`, `source_ref` are **immutable after creation**, classed as metadata and provenance, not content. No free update. A future need for a change needs its own controlled and audited process.
- **Q2.** `exception_codes` is metadata in every case, also when O-07 lets policy open exceptions. Updates follow the policy and leave an audit trail.
- **Q3.** `ship_phone_hmac` is metadata and a lookup index, not content. It must be allowed to become NULL in the erasure process after the order is finalized. No immutability rule may make the erasure fail.
- **T6-A accepted**, with conditions: an explicit classification list; a test that all 22 columns are classified **exactly once** (no duplicate, no missing, none unclassified); a separate test of the immutability of the provenance and identity columns; a separate test of the status transition rules; and **metadata does not mean free update**.
- **`status` is metadata in every state.** The move to `CANCELLED` is handled by its own transition rule and is not reclassified as content.
- **Content list:** `ship_address_enc`, `ship_address_id`, `ship_province_code`, `ship_ward_code`, `shipping_fee`, `order_discount`, `notes` (7 columns). All other columns are metadata; those of identity and provenance have their own immutability rule.

### F.2 The classification that follows (22 columns, each once)
| Class | Columns | Count |
|---|---|---|
| Content (a change moves `content_version`) | `ship_address_enc`, `ship_address_id`, `ship_province_code`, `ship_ward_code`, `shipping_fee`, `order_discount`, `notes` | 7 |
| Metadata, **immutable after creation** (founder-named) | `customer_id`, `livestream_id`, `source`, `source_ref` | 4 |
| Metadata, identity and provenance, immutable (**confirmed by the founder in round 6**) | `tenant_id`, `id`, `created_by`, `created_at` | 4 |
| Metadata with a transition or a policy rule | `status` (rule: no way back to `DRAFT`, `CANCELLED` by its own rule), `ship_phone_hmac` (set with the address, NULL only through the erasure after finalization), `exception_codes` (policy, audited), `cancel_reason` and `cancelled_at` (set once, with `CANCELLED`, tied by a CHECK), `version` (+1 per change), `updated_at` | 7 |
| **Total** | | **22** |

Checked by counting against `0014_orders.sql`; no later migration adds a column to `orders` (a search, not a full read of every migration).

### F.3 Consequences
1. **Cancellation no longer moves `content_version` by column.** ADR-016 today lists cancellation among the content changes (§3, "Two counters") and gives `CancelOrder` a `+1` in the R-01 table. Under this decision the text changes, and **the transition rule of `CANCELLED` must itself invalidate or mark stale an approval made on an earlier snapshot**; otherwise a cancelled order could still be sent. This is the main design point to prove (a test that a cancelled order cannot be submitted after approval).
2. **`ship_phone_hmac` is outside the content list**, but the phone is inside `ship_address_enc`, which is content, so a changed phone still moves `content_version`. The erasure (round 2) can set the hmac to NULL without touching the lock.
3. **Immutability needs a trigger**, and so a migration. Until `0040` is decided that migration cannot reach a database (round 3). Before then the rule exists only as a requirement and as a test that is expected to fail on today's code (no trigger exists).
4. **Erasure vs immutability.** The immutable columns do not include `ship_phone_hmac`, `ship_address_enc` or the other PII-bearing columns, so the erasure of round 2 is not blocked. A separate rule is needed for the erase statement to write content columns (R-03: it bumps `version` and `content_version`); the immutability trigger must not refuse it.
5. **"Metadata is not free update"** needs a rule per metadata column. Today `lsc_app` is granted column-level `UPDATE` in some tables; whether it is on `orders` was not read for this note.
6. The doc `SECURITY_AND_PRIVACY`, `DATABASE_DESIGN` and ADR-016 §3 and R-01 change with the implementation (the plan already says so).

### F.4 Acceptance conditions for T-6 (what has to be shown before it counts as done)
- **TA-1.** A test reads the real columns of `orders` and compares them with the two lists: every column appears in exactly one class; a column in none or in two fails. A new column added to the table fails the test until classified.
- **TA-2.** An update of any of `customer_id`, `livestream_id`, `source`, `source_ref` (and, once confirmed, `tenant_id`, `id`, `created_by`, `created_at`) is refused by the database, and a negative control shows the test fails when the rule is removed.
- **TA-3.** The status transitions: `DRAFT` to `CONFIRMED`, `DRAFT` or `CONFIRMED` to `CANCELLED` allowed; any way back to `DRAFT` refused (X-5); `CANCELLED` is final; a transition that skips the rule is refused.
- **TA-4.** After approval, a cancellation invalidates or marks stale the snapshot (F.3 point 1), and a cancelled order is not submitted.
- **TA-5.** The erasure sets `ship_phone_hmac` to NULL on a finalized order and succeeds while the immutable columns stay unchanged.
- **TA-6.** A content change moves `content_version` once per transaction; a metadata change does not move it.
- **TA-7.** An update of `exception_codes` leaves an audit record (Q2), and the policy that may write it is named.
All of these need design and a migration; none exists. Not run.

### F.5 Open points for the founder after this round
- ~~Confirm `tenant_id`, `id`, `created_by`, `created_at` as immutable.~~ **Confirmed in round 6** (section I).
- Name the "separate controlled process" for a future change of a provenance column, or leave it undefined until it is needed.

## G. TF-1 as decided

### G.1 Decisions (as given)
- **Q4.** **TF1-B first.** **TF1-A is the target architecture** after `0040` is resolved and the next migration is approved on its own. **TF1-C is not the final solution** (it does not settle how two successes with different waybills are shown and kept).
- **TF1-B counts as sufficient only if:** the write is conditional, and an old send's result never overwrites a newer one; **all** the evidence of a late success is kept durably in the audit; the waybill and what staff need to reconcile are kept; the waybill of a `SUCCEEDED` row is never changed; the case can be detected and put into the `MANUAL_RECONCILIATION` process; there is no automatic resend while it waits for reconciliation. **If the current audit log does not guarantee full evidence, TF1-B is not ready to be built, and the founder is told instead of losing data.**
- **TF1-A** (fencing counter and an append-only evidence table, one row per send and per result) is the long-term design; **no migration before `0040` is resolved and approved separately.**
- **Q5.** Authorised operations staff reconcile and cancel the duplicate waybill **directly at the carrier**. The system must not claim a cancellation itself or choose which waybill to cancel. It must keep the evidence of **both** waybills, **who** acted, **when**, and **the carrier's confirmation**.
- **Q6.** A late success while a retry is running: **B, `MANUAL_RECONCILIATION`**. The main waybill result is not overwritten; the late success is preserved; the next retry is stopped during the reconciliation; staff act. This holds also when A is built: every success is recorded; with several waybills the system does not choose or cancel one without a suitable verification mechanism.

### G.2 Is the audit log enough for TF1-B? (checked in the code and the migrations; not run)
**Storage: yes, as far as I read it.**
- `audit_logs` (created as `audit_events` in `0001_foundation.sql`, renamed in `0006`; chain functions in `0002` and `0006`) is append-only and hash-chained per tenant; the hash covers `data` (jsonb), the action, the entity and the actor, so a record cannot be edited without breaking the chain; head anchoring exists (ADR-015, simulated store today).
- `data` is a jsonb object with no size limit that I found in the table or the triggers, so a waybill, the COD, the attempt and the times can be stored.
**Gaps that make TF1-B not ready as it is** (reported, as the founder asked):
1. **The audit write is in the same transaction as the domain write.** Today a late success refused by the `SUCCEEDED` trigger rolls the whole transaction back, **and the audit record with it**: that is how the evidence is lost now. TF1-B must reach the late-result branch **without raising an error**: a conditional `UPDATE` that touches no row, then the audit insert, then commit. This is a code design that is not built or tested.
2. **There is no way to read the evidence by order or by waybill.** `GET /audit-logs` lists by sequence only, with `afterSeq` and `limit`, under `audit.read`; it has no filter by entity or action, and I found no index for it. Staff cannot reasonably find "the late success of this order" without a filter, a screen or a work item. This is **a gap of retrieval, not of storage.**
3. **The waybill cannot be on the row.** `carrier_batch_results` allows a waybill only when the status is `SUCCEEDED` (`CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL))`), so for a row in `MANUAL_RECONCILIATION` the waybill is only in the audit data. That meets "keep the waybill", but not "see it on the row".
4. **The database cannot protect a `SUCCEEDED` waybill today.** The guard trigger allows `SUCCEEDED` to `SUCCEEDED` with another waybill or `cod_accepted`. Until a migration changes it, "never change the waybill of a `SUCCEEDED` row" can be enforced only by the application (`record()` must refuse it) and by tests, not by the database.
5. **The fencing by (`status`, `attempts`) is unproven.** `record()` could apply only if the row still has the status and `attempts` the writer read. `restart()` raises `attempts`; `lease()` for a lookup does not. From the code, a stale create (attempt n) is detected when the row has been restarted (n+1) or has left `REQUESTING`; two lookups of the same row cannot be told apart. I did not look for a case where the same pair comes back (a repeated state), and no concurrency test exists. It needs one (the lease and race tests of the plan).
6. **The `MANUAL_RECONCILIATION` stop already exists in the code.** The claim returns without a call for `SUCCEEDED`, `FAILED_FINAL` and `MANUAL_RECONCILIATION` (`submit-approved-item.ts` line 61), and `restart()` works only from `FAILED_RETRYABLE`, so no automatic resend runs while the row waits. Read, not tested for this case.
7. **Q5 evidence has no structured home.** Who cancelled which waybill, when, and the carrier's confirmation would be an audit record of a new operator use case (not built); the carrier's confirmation is free text or a reference in `data`. Whether such a use case needs its own permission was not decided.

**Conclusion for the founder:** the audit log is durable and tamper-evident enough to hold the evidence, so storage is not the obstacle. **TF1-B is not ready to build** until points 1, 2 and 5 are designed and proven, and point 4 is accepted as an application-level guard only until the migration. This is reported; no code was changed.

### G.3 Acceptance conditions for TF1-B (to show before it counts as done)
- **TB-1.** A late success of an old send, arriving after a restart, does not change the row of the newer send (a test with two writers; the row keeps its newer attempt).
- **TB-2.** A late success arriving when the row is already `SUCCEEDED` does **not** change `waybill` or `cod_accepted`, **does not raise**, and leaves an audit record with the late waybill, the COD, the attempt, the times and the writer (the record is in the committed data, not rolled back).
- **TB-3.** A late success on a non-final row moves it to `MANUAL_RECONCILIATION` with a reason code, and the audit record carries the waybill.
- **TB-4.** While the row is in `MANUAL_RECONCILIATION`, no automatic resend runs (a test of the worker and of the retry schedule).
- **TB-5.** Staff can find the late-success evidence of an order (a read path by order and by waybill; to be designed).
- **TB-6.** Two successes with different waybills: both are kept; the system makes no claim of cancellation and chooses none (Q5); an operator step records who, when and the carrier's confirmation.
- **TB-7.** A negative control: the same tests fail on today's code.
All of these are unbuilt and unrun. TF1-A and TF1-C are not covered here.

### G.4 Name of the final status
With TF1-B the row uses the existing `MANUAL_RECONCILIATION` and a reason code (for example `LATE_SUCCESS`); **no new status name is chosen**, which needs a migration. A new name is for TF1-A, after `0040`.

### G.5 Open points for the founder after this round
- Whether TF1-B may be built at all while points 1, 2 and 5 of G.2 are open, or must wait for a design of the retrieval path.
- Which permission lets staff record the cancellation of a duplicate waybill (Q5).
- Whether the reason code `LATE_SUCCESS` is acceptable, or another is wanted.
- The founder's earlier decision that R evidence is not cited remains: nothing here cites it.

## H. Status of the ADR-016 acceptance items after round 4 and 5
| Item | State |
|---|---|
| 11.A (documents and design) | accepted by the founder, round 4; not an implementation |
| Remaining mechanisms | principle accepted: design what is missing, prove what is unproven |
| T-6 | decided in principle (round 5); the exact list awaits confirmation of F.5 and a check against the definition of T-6 |
| TF-1 | TF1-B first, TF1-A target; TF1-B not ready (G.2); the name of the status not fixed |
| R evidence | **not** cited |
| `0040`, H1, `NO PUSH` | unchanged |

---

# Round 6 (2026-12-04): decisions on the four columns, the gate on TF1-B, and the permission of Q5

**Scope stated by the founder.** Decisions about design and policy. They do not allow implementing the permission, changing authorization, editing code, a migration or a database, staging, committing, pushing, opening a pull request or merging. R evidence is still not cited in ADR-016. `0040` stays HELD, H1 HIGH and open, `NO PUSH` stands. This section is in the working tree only; nothing was staged or committed.

## I. T-6: the four identity columns
**Decided:** `id`, `tenant_id`, `created_by`, `created_at` are immutable after the order is created. No `UPDATE` of them. A disabled account of the creator, or the erasure of personal data, does not change the rule.

Consequences, read from `0014_orders.sql` (not run):
1. `created_by` is `uuid REFERENCES users (id)` with **no** `ON DELETE` or `ON UPDATE` action. The reference does not rewrite the column, so the rule does not conflict with the foreign key. Whether a user row can be deleted at all (an erasure of a staff user) was **not read**; if a deletion were wanted it would hit the foreign key before the immutability rule.
2. With round 5 the immutable set is now **eight** columns: `id`, `tenant_id`, `created_by`, `created_at`, `customer_id`, `livestream_id`, `source`, `source_ref`. TA-2 (section F.4) covers all eight, and a negative control must show the test fails when the rule is removed.
3. A disabled creator account changes `users`, not `orders`; a test must show that disabling a user leaves these columns untouched (new test TA-8).
4. The rule is a trigger, so a migration. It cannot reach a database before `0040` is decided (round 3).

## J. The gate on TF1-B, and what "the evidence path" has to contain
**Decided:** TF1-B is **not** to be built while the evidence path is undesigned and unaccepted. First describe and settle the gaps of **recording, retrieval, linking and authorization** of the late-success evidence. Only design and acceptance criteria continue. No implementation, no database change.

Everything below is a **design proposal for the founder to accept or change**. None of it exists, and none was run.

### J.1 Recording (what is written, and when)
| # | Requirement | Note |
|---|---|---|
| RC-1 | The result of an old send never changes the row of a newer send, and never changes a `SUCCEEDED` row (the waybill and the COD stay) | application guard until a migration (G.2 point 4) |
| RC-2 | The late-result branch **does not raise an error**. It uses a conditional `UPDATE` that may touch no row, reads whether a row changed, then writes the audit event, and the transaction commits | today a raised error from the `SUCCEEDED` trigger rolls the audit record back with the data (G.2 point 1) |
| RC-3 | One audit event per late result, with at least: the carrier-result id, the export item id, the order id, the approval item id, the carrier, `client_order_code`, the late `waybill`, `cod_accepted`, `cod_sent`, the attempt of the writer, the attempt and status the row had when the write was refused, whether it came from the create answer or from a lookup, the time, and the waybill already on the row when there is one | the audit `data` is jsonb with no size limit that I found |
| RC-4 | The action names follow the audit CHECK (`^[a-z_]+(\.[a-z_]+)+$`), for example `shipping.late_success_recorded` (proposed names, not chosen) | |
| RC-5 | A **grade of evidence** on each event: `CARRIER_ANSWER` (the answer of the create call), `CARRIER_LOOKUP` (a later lookup by client code), `OPERATOR_STATEMENT` (staff report, not verified). "Verified late success" means one of the first two | the founder's wording is "verified" |
| RC-6 | The same late result seen twice (the same waybill from the same source) must not flood the log. How to detect it without a new index is **open** (J.3) | |
| RC-7 | The row of a late success on a **non-final** row goes to `MANUAL_RECONCILIATION` with `last_error_code = 'LATE_SUCCESS'` (reason code only; accepted by the founder, round 6, see section K) | |
| RC-8 | **If the audit insert itself fails** (the database is unavailable), nothing can be recorded and the transaction rolls back. The recovery rests on the carrier: `client_order_code` is fixed per export item, so a later lookup by that code can find the parcel again, **where the adapter supports lookup** (`lookupByClientCode`). Where it does not (`LOOKUP_NOT_SUPPORTED`), the late success is not recoverable by the system. A structured log line is a last resort, not evidence | stated as a limit, not solved |

### J.2 Linking
- One set of keys on every event: carrier-result id (also the audit `entity_id`), export item id, order id, approval item id, `client_order_code`, waybill, and for the second success the `related_waybill` of the first.
- A later operator record (section K) names the evidence events it relies on by their audit `id` (the audit `id` is a unique uuid; `seq` is per tenant). Audit rows are immutable, so such a link stays valid. The database cannot enforce the link (it is inside jsonb); a test and the use case must.
- The decision of which waybill is the "main" one is **not** the system's (Q5): the events keep both, and the staff decide at the carrier.

### J.3 Retrieval (the gap of G.2 point 2)
Today `GET /audit-logs` lists by sequence only, under `audit.read`, with `afterSeq` and `limit` (max 500), no filter by action or entity. The table has a primary key `(tenant_id, seq)` and I found **no index on the entity or the action** in migrations 0001, 0002 and 0006.
| Option | How | Consequence |
|---|---|---|
| RT-1 | A read use case for the evidence of **one order or one carrier result** (by id), which filters `audit_logs` on `entity_type`, `entity_id` and the action prefix | without an index each call scans the tenant's audit log; cost unknown, to be measured on a large dataset; no migration |
| RT-2 | The same, plus an index on `(tenant_id, entity_type, entity_id)` | fast; **needs a migration** (blocked behind `0040`) |
| RT-3 | Start from the work list: the rows of `carrier_batch_results` in `MANUAL_RECONCILIATION` (a small set), then fetch the evidence of each row by RT-1 or RT-2 | bounds the number of calls; the list of rows needs its own query and screen (not built) |
Proposal: **RT-3 with RT-1 now and RT-2 after `0040`**. By waybill: the waybill lives in the audit `data` only, so a search by waybill is a scan of jsonb unless an index is added; start from the order or the row, not from the waybill, until then.
**Who may read:** `audit.read` is tenant-wide and shows the whole log. Reconciliation staff should not need it. Proposal: a narrower read use case gated by the reconciliation permission of section K (or a sibling read permission, a choice for the founder), returning only these events.

### J.4 Authorization of the late-success evidence
- **Written** by the system (the worker), with no user permission; the actor of the event is the system or the worker identity. How the audit port records a system actor (`actorUserId` null or not) was not read.
- **Read** through the narrower use case above; not through a new right to the full audit log.
- **Acted on** (the external cancellation record) only with the permission of section K.
- The tenant boundary is the tenant row security of `audit_logs` and of `carrier_batch_results` (already in place); central operators follow assignment ∩ shop authorization (ADR-005). I did not read how that applies to a new use case.

### J.5 The gaps that remain after this design (reported, as the founder asked)
| # | Gap | Where it stands |
|---|---|---|
| GP-1 | The conditional write and the no-raise path of RC-2 are not built or tested | needs design review, then tests TB-1..TB-4 |
| GP-2 | No index for retrieval (RT-2) | blocked behind `0040` |
| GP-3 | Dedupe of repeated late results (RC-6) | open, depends on GP-2 or an accepted scan |
| GP-4 | The fencing by (`status`, `attempts`) is unproven and two lookups cannot be told apart | needs a concurrency test |
| GP-5 | No screen or list for `MANUAL_RECONCILIATION` rows with their evidence | not designed in detail (the `ResolveCarrierOutcome` of ADR-016 is a proposal; I found no such use case in `apps/api/src`) |
| GP-6 | The database does not protect a `SUCCEEDED` waybill | blocked behind `0040` |
| GP-7 | No place for the carrier's confirmation (an attachment); only text or a reference in the audit `data` | no file store was found for this; hosting is undecided |
| GP-8 | Recovery when the audit insert fails and the adapter has no lookup (RC-8) | a stated limit |
| GP-9 | A per-order scope for the operator (section K.3) | not in the repository |
**TF1-B stays not ready to build** until the founder accepts this design and GP-1, GP-4 and GP-5 have designs and tests that fail on today's code.

## K. Q5: the permission to record an external cancellation

### K.1 Decided by the founder
- A dedicated permission, proposed as `carrier_shipment.reconciliation.record_external_cancellation`. It **records** a cancellation that staff performed **directly with the carrier, outside LiveCommerce**. It is **not** a right to cancel a waybill through the system.
- Only for designated operations staff. Limited by tenant and by the orders they may act on. **Not given to all `order_staff` by default.**
- Each action has an audit event and its evidence. The record distinguishes **request to cancel**, **the carrier confirmed the cancellation**, and **result not verified**. **No success may be recorded without the carrier's confirmation.**
- `LATE_SUCCESS` is accepted as a reason code that names only what caused the reconciliation case. It is **not** used in place of the result of a cancellation.

### K.2 Findings against the repository (read, not run)
1. **The name does not pass the existing database rule.** `permissions.code` has `CHECK (code ~ '^[a-z]+(\.[a-z_]+)+$')` (`0001_foundation.sql`): the **first** segment may contain letters only, no underscore. `carrier_shipment` has one, so the code would be refused. Names that pass and keep the meaning, for the founder to choose (nothing chosen): `carriers.reconciliation.record_external_cancellation`, or `shipments.reconciliation.record_external_cancellation`. Changing the rule would itself need a migration. The existing codes are `carriers.manage` and `reconciliation.manage`.
2. **A permission is a row in `permissions`** inserted by a migration, repeated in `PERMISSIONS` (`apps/api/src/shared/domain/permissions.ts`) and checked by `test/rbac.test.ts`. A new permission therefore needs a migration (blocked behind `0040`) and a code change, not only a decision.
3. **Privileged or not.** `permissions.is_privileged` forces TOTP 2FA for a membership that holds it. Whether this permission is privileged is **not decided** (a choice for the founder; the server-side step-up of O-22 is not built).
4. **Granting to named staff only** means a role that holds only this permission and is given to chosen members, not a change of `order_staff`. The single-role grant and revoke that keeps other roles, and the restricted roles of ADR-016 (O-15, O-20, X-1, Y-4), are proposals and **not built**.
5. **No per-order scope exists.** Permissions are tenant-wide per membership. A limit "to the orders they may act on" has no mechanism today. A state-based limit can be a **precondition**: the action is allowed only for an order whose carrier row has an open late-success evidence event, which is a design choice for the founder; a scope by order list would be a new mechanism.
6. Central operators: assignment ∩ shop authorization (ADR-005) applies; how it would apply here was not read.

### K.3 The record of an external cancellation (design proposal)
Three audit actions, none of which says the system cancelled (names proposed, not chosen), always carrying the order, the carrier-result id, the waybill concerned, the staff user, the time and a link to the evidence events (J.2):
| Event | Meaning | Required content |
|---|---|---|
| `shipping.external_cancellation_requested` | staff asked the carrier to cancel waybill W (by portal, phone or email) | the waybill, the channel, the time of the request, a note |
| `shipping.external_cancellation_confirmed` | the carrier **confirmed** the cancellation of W | the **carrier's confirmation reference or text**, the time the carrier gives, the channel; **refused if no confirmation is given** |
| `shipping.external_cancellation_unverified` | the result could not be verified | what was tried and why it is not verified; the case stays open |
The system never marks a waybill cancelled by itself, never chooses which waybill to cancel, and the row of the first success is **not changed** by these events. An attachment of the carrier's confirmation has no store today (GP-7): the reference or text goes into the audit `data`.

### K.4 Acceptance conditions (to show before it counts as done)
- **TP-1.** A user without the permission cannot record any of the three events; `order_staff` as shipped does not hold it.
- **TP-2.** The `confirmed` event is refused when the confirmation reference or text is missing.
- **TP-3.** Each event is one audit record with the keys of J.2, in one transaction with any state change.
- **TP-4.** No code path writes a cancelled state or a cancelled waybill by itself.
- **TP-5.** Tenant isolation: another tenant's order cannot be acted on.
- **TP-6.** The precondition of K.2 point 5 (the order has an open late-success event), if the founder chooses it.
- **TP-7.** The permission code satisfies the database CHECK; the permission appears in `PERMISSIONS`, in the `permissions` table and in `rbac.test.ts` together.
- **TP-8.** A negative control: the tests fail on today's code, where none of this exists.
All unbuilt and unrun.

## L. Questions for the founder after round 6
1. **Permission name** (K.2 point 1): `carriers.reconciliation.record_external_cancellation`, or `shipments.reconciliation.record_external_cancellation`, or a rule change (a migration)?
2. **Privileged** (TOTP required) or not (K.2 point 3)?
3. **Scope:** accept the state-based precondition (K.2 point 5), or require a scope by order list (a new mechanism)?
4. **Read access:** the narrower evidence read gated by the same permission, or a sibling read permission (J.3)?
5. **Retrieval:** accept RT-3 with RT-1 now and RT-2 after `0040`, knowing that RT-1 scans the tenant's audit log (J.3)?
6. **Evidence grades** (RC-5) and the three event names, as proposed or changed?
7. Is a text reference enough as "the carrier's confirmation" until a file store exists (GP-7)?

## M. Status after round 6
| Item | State |
|---|---|
| T-6 immutable columns | eight columns, confirmed; implementation and migration not allowed or possible yet |
| TF1-B | **not ready to build**; the evidence path is designed above and awaits the founder; gaps GP-1..GP-9 |
| Q5 permission | decided in principle; the name conflicts with the database CHECK; the permission and the authorization change are not allowed yet |
| `LATE_SUCCESS` | accepted as a reason code for the cause only |
| R evidence | not cited |
| `0040`, H1, `NO PUSH` | unchanged |

---

# Round 7 (2026-12-04): the founder's answers to section L, and what the current schema cannot meet

**Scope stated by the founder.** Design decisions only. No change to authorization code, the audit schema, a database or a migration; no staging, commit, push, pull request or merge without a separate approval. R evidence is not cited. `0040` HELD, H1 HIGH and open, `NO PUSH`. This section is in the working tree only. **Reported first: the conditions that the schema of today cannot meet (section P).**

## N. Decisions (as given)
| # | Decision |
|---|---|
| L1 | Namespace `shipments.*`. The permission to record is `shipments.reconciliation.record_external_cancellation`. It concerns the reconciliation of shipments, not the configuration of carriers |
| L2 | **Privileged**, with TOTP or step-up before the record is made. Use the existing privileged mechanism; **do not build a new TOTP mechanism** |
| L3 | Eligibility by state and event, no list of orders. Allowed only when: the order belongs to the tenant of the actor; **an unhandled late-success event exists**; the event is linked exactly to the waybill and the send under reconciliation; **no final result exists yet**; and the condition is **still valid at the moment of the write**. Re-check at the write, handle concurrent updates, and do not rely on a state loaded earlier in the UI |
| L4 | A separate read permission, `shipments.reconciliation.read_evidence`. Reading does not imply writing. Every read is audited, limited to the tenant, with minimum data. No TOTP for the ordinary read unless the general security policy already requires it |
| L5 | Accept RT-3 and RT-1 for the first version **if**: queries are limited by tenant and by order or waybill identity; they are paged with a stable order; they **do not load or scan the whole audit log of the tenant on every call**; they never cross tenant isolation. **If the schema or the way of querying cannot meet this: stop, report, propose an index; create no index and no migration** |
| L6 | Three events: `EXTERNAL_CANCELLATION_REPORTED`, `EXTERNAL_CANCELLATION_REFERENCE_RECORDED`, `EXTERNAL_CANCELLATION_CONFIRMED`. Three evidence levels: `STAFF_ATTESTED`, `CARRIER_REFERENCE_ONLY`, `CARRIER_VERIFIED`. **Only `CARRIER_VERIFIED` is enough to record that the carrier confirmed a cancellation.** Events are append-only and trace the actor, tenant, waybill, time and the link between sends. The official names follow the convention of the event catalog, without changing the meaning |
| L7 | Text typed by staff is **not** enough to confirm that the carrier cancelled. A ticket code or reference issued by the carrier is kept as `CARRIER_REFERENCE_ONLY`, unless it can be verified independently from an official source of the carrier. **The absence of a file store does not lower the standard of verification** |

## O. How each decision reads against the repository (read, not run)
1. **L1 and the read permission pass the database rule.** `permissions.code` must match `^[a-z]+(\.[a-z_]+)+$`; `shipments.reconciliation.record_external_cancellation` and `shipments.reconciliation.read_evidence` both match (the first segment is letters only). Each is still a row in `permissions` added by a migration, a line in `PERMISSIONS` and a check in `rbac.test.ts` (blocked behind `0040`).
2. **Event names.** The audit `action` must match `^[a-z_]+(\.[a-z_]+)+$`, and the existing actions are lowercase and dotted (`approval.decided`, `auth.login.succeeded`, `shipping.submission_result`). The three names as written, in capitals without a dot, **would be refused** by the audit CHECK. Names that keep the meaning and follow the convention (proposed, not chosen): `shipping.external_cancellation_reported`, `shipping.external_cancellation_reference_recorded`, `shipping.external_cancellation_confirmed`. I **found no separate event-catalog document**; the convention is the CHECK and the existing actions. If a catalog exists elsewhere, I did not find it.
3. **Mapping of levels to events (design).** `REPORTED` carries `STAFF_ATTESTED`. `REFERENCE_RECORDED` carries `CARRIER_REFERENCE_ONLY`. `CONFIRMED` is allowed **only** with `CARRIER_VERIFIED`; a reference without independent verification never produces `CONFIRMED`. The level is a field in the audit `data`.
4. **Tenant isolation exists.** `audit_logs` has row-level security with the policy `tenant_isolation` on `tenant_id` (`0005_rls_and_grants.sql`), and `lsc_app` has only `SELECT` and `INSERT` on it. A query through the application role cannot read another tenant's events.
5. **Stable order and paging exist.** The table's primary key is `(tenant_id, seq)` and `seq` is gap-free per tenant, so keyset paging by `seq` is stable.
6. **Audit appends are serialized per tenant.** Each insert takes a per-tenant advisory lock until the end of the transaction (`0002`). A read that must itself be audited (L4) inserts a row, so it takes that lock; the read must write its audit event last and stay short, or it will queue behind and block the writers of the same tenant.

## P. Conditions the current schema cannot meet (reported, as the founder asked)
| # | Condition | Why not, from the schema and the code | Needs |
|---|---|---|---|
| **P-1** | **L5: retrieval limited by tenant and by order or waybill, without scanning the whole audit log** | No index on `audit_logs` exists apart from its primary key `(tenant_id, seq)` (a search of every migration found none). A filter by `entity_id`, by action or by a field of `data` is a scan of the tenant's log. The scan can be bounded from below: the carrier row has `created_at`, and `occurred_at` is set under the append lock in step with `seq` (`0002`), so the first relevant `seq` can be found by a binary search on the primary key. **Even so the scan covers every event since that row was created**, so for an old row it is close to the whole log. **The bound is not a guarantee and the L5 condition is not met in general** | **An index (proposal below). Stop here, as decided; nothing created** |
| **P-2** | **L3: "an unhandled late-success event exists" and "no final result yet"** | The audit log is append-only, so "unhandled" and "final" are **derived** by reading events, which is P-1. The row of `carrier_batch_results` carries a marker (`MANUAL_RECONCILIATION`, `LATE_SUCCESS`) **only when the late success meets a non-final row**. When it meets a row already `SUCCEEDED` (the second parcel) the row cannot change (the table refuses to leave `SUCCEEDED`, and a waybill outside `SUCCEEDED` is forbidden by a CHECK), so **no row marks the case**. The case that matters most (two waybills) has no cheap eligibility test | An index (P-1), or a table of cases (the TF1-A direction) |
| **P-3** | **RT-3: a work list of the cases** | The list would be "rows in `MANUAL_RECONCILIATION`". `carrier_batch_results` has no index on `status` (its indexes are the unique ones on the export item, the client code, the waybill and one `SUCCEEDED` per item), so the list is a scan of the tenant's rows (small, but not an index), **and it cannot contain the two-waybill case of P-2** | A table of cases or a marker; or accept a list that omits that case (not acceptable for Q5) |
| **P-4** | **L2: privileged with TOTP or step-up before the record** | The existing mechanism is `permissions.is_privileged`: a membership holding any privileged permission **must have TOTP enrolled** to get a full session (`authenticate-request.ts` line 50: `state.privileged && !state.totpEnabled` leads to `MFA_ENROLLMENT_REQUIRED`). It is checked at **authentication**. **It does not ask for a TOTP code at the moment of the action.** A per-action code is the "server-side step-up" of ADR-016 O-22, which is not built, and the founder says not to build a new TOTP mechanism. So the existing mechanism gives "the staff member has 2FA enrolled", **not** "a fresh code for this record". `TotpChecker` exists, but only login and enrolment use it | A decision: is "2FA enrolled" enough, or is the step-up (O-22) required before this permission exists |
| **P-5** | **L6 and L7: `CARRIER_VERIFIED`** | The carrier port (`ports.ts`) has `createOrder`, `findByClientCode`, `trackingEvents` (polling), and a follow-up call. **It has no operation that cancels, and none that reads the cancellation state of a waybill.** `trackingEvents` could carry a "cancelled" event in a real adapter, but the only adapter today is the simulator, which production refuses (`isSimulated`; Phase 8.7 needs a sandbox account). **Today nothing can produce `CARRIER_VERIFIED`**, so `EXTERNAL_CANCELLATION_CONFIRMED` cannot be recorded in production, and a free-text confirmation is excluded by L7. Until an adapter or an official channel of the carrier is defined, the highest level reachable is `CARRIER_REFERENCE_ONLY` | Phase 8.7 (an adapter and a sandbox), or a defined official channel of verification |
| **P-6** | **L3: re-check at the write, concurrency** | Possible without a schema change: take `SELECT ... FOR UPDATE` on the `carrier_batch_results` row as the mutex, re-read the evidence, then insert. It is only as good as P-1 and P-2, because the re-read is a read of audit | follows P-1 |
| **P-7** | **L4: audited reads with minimum data** | `audit.record` exists and works inside a transaction; the read use case must return a fixed set of fields (waybill, COD, attempt, times, level), not the raw `data`. It is a design point, not a schema gap. See O.6 for the lock | design |
| **P-8** | An index cannot be built the usual safe way | The migration runner of ADR-018 runs every migration **in one transaction**, so `CREATE INDEX CONCURRENTLY` (which cannot run inside a transaction) is not available. A plain `CREATE INDEX` on `audit_logs` blocks every insert into it while it builds, and all audit writes of all tenants wait. Harmless on a small table; a risk on a large one | the founder's decision about when and how |

### P.1 Proposal for an index (nothing created; blocked behind `0040` in any case)
- **Option IX-1:** `(tenant_id, entity_type, entity_id, seq)` on `audit_logs`. Serves "all events of one carrier result", in order, paged by `seq`. Costs an index write on **every** audit insert of every tenant.
- **Option IX-2:** the same index as a **partial** one, `WHERE action LIKE 'shipping.%'` (or only the three cancellation actions and the late-success action). Much smaller, and a write to it only when the action matches. It serves this use and nothing else.
- **Option IX-3 (the TF1-A direction):** no audit index; a dedicated append-only table of late results and of cancellation records (one row per send, per result and per operator event), indexed by tenant and order, written in the same transaction as the audit event. It answers P-2 and P-3 (a row is the marker) and is the target the founder already named. It is a new tenant table (tenant id, `UNIQUE (tenant_id, id)`, composite foreign keys, RLS, grants, test classification).
My reading: **IX-2 as a bridge, IX-3 as the target**; neither is decided, and both need a migration after `0040`.

## Q. What this round changes in the earlier design
- Sections J.3 and K.3: the events are named by the convention (O.2), and the level is part of every event (O.3).
- Section K.2 points 1 and 3 are answered by L1 and L2. K.2 point 5 is answered by L3, with the finding P-2 that the two-waybill case has no marker.
- Section L is closed by the founder; open questions for the founder are in R below.

## R. Questions for the founder after round 7
1. **P-1 and P-2:** may the design go forward on the assumption that an index (IX-2 now, IX-3 later) will be proposed in the migration after `0040`, with TF1-B **not built** until then? Or is a different way wanted for the first version?
2. **P-4:** is "2FA enrolled" (the existing mechanism) enough for `record_external_cancellation`, or must it wait for the per-action step-up (O-22)? The founder's text says both "use the existing mechanism" and "TOTP before the record"; the existing mechanism does only the first.
3. **P-5:** until a real adapter exists, accept that `EXTERNAL_CANCELLATION_CONFIRMED` cannot be recorded in production (only `REPORTED` and `REFERENCE_RECORDED`), or define an official carrier channel of verification now?
4. **P-3:** the two-waybill case is not listed by any row. Accept that the work list is built from the cases table of IX-3, so that the case list is incomplete until then?
5. The names `shipping.external_cancellation_*` as the official ones (O.2), since the capital names fail the CHECK?

## S. Status after round 7
| Item | State |
|---|---|
| L1 to L7 | decided in principle; recorded above |
| Retrieval limited by tenant and identity (L5) | **cannot be met by the current schema**; an index is proposed (P.1), none created |
| Step-up before the record (L2) | **not provided** by the existing mechanism (P-4) |
| `CARRIER_VERIFIED` | **unobtainable** until a real adapter or an official channel exists (P-5) |
| TF1-B | **not ready to build**; gaps GP-1..GP-9 and P-1..P-8 |
| R evidence | not cited |
| `0040`, H1, `NO PUSH` | unchanged |

---

# Round 8 (2026-12-04): the founder's answers to section R, the dependencies and what is still missing

**Scope stated by the founder.** Design and policy only. No implementation of TF1-B, of an index, of the permission or of O-22; no change to a database or a migration; no staging, commit, push, pull request or merge without a separate approval. R evidence is not cited. `0040` HELD, H1 HIGH and open, `NO PUSH`. This section is in the working tree only.

## T. Decisions (as given)
| # | Decision |
|---|---|
| R1 | **IX-2 first, IX-3 after `0040` is resolved.** IX-2 may be built only through a migration or schema path that is allowed, never to get round `0040`; if IX-2 needs a migration that `0040` blocks, it waits. IX-3 only after `0040` has had an independent human review, the founder has approved it, and it has been applied by its own process. **TF1-B is not implemented until the evidence path and the indexes it needs are designed, completed and verified.** No migration is created and no database change applied on the agent's own initiative |
| R2 | **Enrolled 2FA is not enough.** `shipments.reconciliation.record_external_cancellation` **requires step-up authentication as in O-22**. Until O-22 is implemented and verified, **the permission is not activated for real use**. No substitute TOTP mechanism is built and the security condition is not lowered |
| R3 | **Production limits** while no adapter can verify with the carrier: `shipping.external_cancellation_reported` may be recorded; `shipping.external_cancellation_reference_recorded` may be recorded; **`shipping.external_cancellation_confirmed` may not**. Staff statements and unverified references are not used to conclude that the carrier cancelled. `CONFIRMED` opens only with a real, verified adapter; any change to the verification mechanism is reviewed separately |
| R4 | The present list is a **provisional operational task list** until the case table exists: it is **not** declared complete; no responsibility or SLA is assumed settled; work with no owner is shown as unowned; **no pending reconciliation case is lost or skipped**. Assignment and responsibility are completed after the case table |
| R5 | The official **event** names are `shipping.external_cancellation_reported`, `shipping.external_cancellation_reference_recorded`, `shipping.external_cancellation_confirmed`. They are an event namespace and do not change the permission namespace `shipments.*`. They are used the same way in the event catalog, the documents and the contracts; **no dual emission of two sets of names** |

## U. What follows from these decisions

### U.1 Effective state: the external-cancellation record is not usable for real work
- R2 and R1 together mean that, today, **no one can be given and use the permission**, because step-up (O-22) is not built, and a new permission needs a migration that `0040` blocks. So the whole external-cancellation record stays a **design** until both conditions are met. This is by the founder's decision, not a defect.
- R3 means that even when it is usable, in production the highest event is `shipping.external_cancellation_reference_recorded` (level `CARRIER_REFERENCE_ONLY`), until an adapter can verify.
- `shipping.external_cancellation_confirmed` is **refused in production**; the simulator is refused in production too, so there is no production path to it at all (P-5).

### U.2 The chain of dependencies
| Step | Needs | Blocked by |
|---|---|---|
| 1. Independent human review of `0040`, the founder's approval, its application by its own process | a reviewer; the founder's approval | the review has not started (seeking a reviewer is deferred, founder decision of 2026-12-01) |
| 2. IX-2 (an index on `audit_logs`) | a migration, which would be numbered after `0040` (no gaps allowed, ADR-018) | step 1 |
| 3. The evidence read path (RT-1 and RT-3) meeting L5 | step 2, and the design in section J | step 2 |
| 4. TF1-B (conditional write, the late-success events) | steps 2 and 3 designed, completed and verified; tests TB-1..TB-7 | steps 2 and 3 |
| 5. IX-3 (the case table) | a new tenant table in a migration after step 1; the founder's separate approval | step 1 |
| 6. The permissions `shipments.reconciliation.record_external_cancellation` and `shipments.reconciliation.read_evidence` | a migration inserting two rows in `permissions`, `PERMISSIONS`, `rbac.test.ts` | step 1 |
| 7. O-22: server-side step-up TOTP in action use cases | a design, an implementation and tests (STP-01..STP-05, STP-08); the `TotpChecker` exists but only login and enrolment use it | nothing technical, but it is not designed or approved for build |
| 8. `shipping.external_cancellation_confirmed` in production | a real adapter with a way to verify a cancellation, tested | Phase 8.7 (a sandbox account) and a separate review |
Everything that needs a migration waits for step 1. The only items that do not need a migration are the design documents and, later, O-22 and the code of TF1-B's conditional write; the founder has stopped TF1-B until its evidence path and indexes are verified, so it waits as well.

### U.3 What is missing (reported)
1. **A reviewer for `0040`.** Everything above waits on it; no reviewer is named and the search is deferred. This is the single longest dependency.
2. **A design of O-22** (step-up in action use cases). ADR-016 lists the tests STP-01..STP-05 and STP-08 but I found no design text that is built from.
3. **A real carrier adapter that can verify a cancellation** (and a sandbox account). Phase 8.7 has not started.
4. **The case table (IX-3) and a design of the work list** for the unowned cases (R4).
5. **The official event catalog.** I found no separate catalog document; the convention is the audit CHECK and the existing actions. R5 asks for consistency "in the event catalog": either a catalog is to be created (a document) or the existing list of actions is the catalog. Not decided.
6. **Names of the late-success events.** The names of the events that record a late result (section J.1, RC-4, for example `shipping.late_success_recorded`) were proposed and are **not official**; only the three external-cancellation names are. They are still open.
7. **Evidence levels.** The three levels (`STAFF_ATTESTED`, `CARRIER_REFERENCE_ONLY`, `CARRIER_VERIFIED`) are as decided in round 7; where they are stored (a field in the audit `data`) follows from J.1.

### U.4 Provisional task list (R4): what the design must show
- **The list is labelled provisional** in any screen or report. It is built from rows in `MANUAL_RECONCILIATION` and from the late-success events a user can reach (J.3), and **it says it does not include** the case of two successful waybills on a row already `SUCCEEDED` until the case table exists (P-2, P-3).
- **No owner is shown as "unowned"**, not as assigned. No SLA and no responsibility is stated.
- **No case is dropped:** a late result that cannot be written to the audit (the database is unavailable, RC-8) is a known loss and is reported as a limit; a case found later by a lookup is added.
- Assignment, responsibility and any SLA are left for after IX-3.

### U.5 Added or changed acceptance conditions
- **TE-1.** Only the three official external-cancellation names are emitted, and only once each (no dual emission); a test scans the code for any other name of this family and for a second name for the same event.
- **TE-2.** The three names satisfy the audit CHECK `^[a-z_]+(\.[a-z_]+)+$`.
- **TE-3.** **In production, `shipping.external_cancellation_confirmed` is refused** whatever the input; a negative control shows the refusal is the only thing that stops it.
- **TE-4.** `REFERENCE_RECORDED` carries the level `CARRIER_REFERENCE_ONLY` and never `CARRIER_VERIFIED`; `REPORTED` carries `STAFF_ATTESTED`.
- **TS-1.** The record use case **requires a fresh step-up proof (O-22)**; enrolled 2FA alone is refused (a negative control with an enrolled user and no step-up).
- **TS-2.** **The permission cannot be assigned or used for real work while O-22 is unbuilt** (a switch that is off by default, with a test; how the switch is expressed is a design point, not decided here).
- **TL-1.** The work list names itself provisional, shows unowned cases as unowned, and a test shows a `MANUAL_RECONCILIATION` row never disappears from it.
All unbuilt and unrun.

## V. Status after round 8
| Item | State |
|---|---|
| Event names | official: the three `shipping.external_cancellation_*`; late-success event names still open |
| Permission `record_external_cancellation` | decided; **not active**; needs O-22 and a migration |
| Permission `read_evidence` | decided; needs a migration |
| IX-2, IX-3 | sequence accepted; both wait for `0040` |
| TF1-B | **not to be implemented** until the evidence path and indexes are designed, completed and verified |
| `CONFIRMED` in production | **refused**; no path until a real verifying adapter exists |
| Task list | provisional, not complete, unowned cases shown as such |
| R evidence | not cited |
| `0040`, H1, `NO PUSH` | unchanged |

---

# Round 9 (2026-12-04): the founder's directions for the gaps of U.3, and where each stands

**Scope stated by the founder.** Directions and design instructions. Only the documentation changes that are permitted. No implementation, no change to authorization, database or migration; no staging, commit, push, pull request or merge without a separate permission. R evidence is not cited. `0040` HELD, H1 HIGH and open, `NO PUSH`. This section is in the working tree only.

## W. Decisions (as given, shortened)
1. **Reviewer for `0040`:** keep the current decision: the search for an independent reviewer stays deferred. `HUMAN_REVIEW_DRAFT.md` stays DRAFT, pending independent human review. `0040` stays HELD and may not be applied. **No AI is chosen as a substitute reviewer.** The stream is deferred and is not to be reopened by the agent.
2. **O-22:** a separate design first, mapping STP-01 to STP-05 and STP-08 to authentication freshness, binding of the action, expiration, replay prevention, failure handling and audit; **no policy value that is not decided may be set.**
3. **Verifying adapter:** research each carrier, make a capability matrix, find the official source of verification. Until a real, tested adapter exists, production records only `REPORTED` and `REFERENCE_RECORDED`; `CONFIRMED` is not emitted from a simulator or from a statement.
4. **Shift table (IX-3):** keep the provisional task list until it exists; assign no person, set no SLA, do not call the list complete; design assignment and escalation after there is data about who is on duty.
5. **Event catalog:** create a separate Event Catalog document as the standard source for domain events; the existing action list does not stand in for it; the three external-cancellation events go in with their name and meaning unchanged.
6. **Late-success events:** names such as `shipping.late_success_recorded` stay PROPOSED until TF1-B, the evidence model and the event semantics are complete; the founder decides the final names then.
**Order of work:** O-22 design, Event Catalog, evidence retrieval path, adapter research, shift table. The reviewer stream stays deferred.

## X. What was done and where each dependency stands (documents only; each is a working-tree file, nothing staged)
| # | Dependency | Document | State | Evidence of completion |
|---|---|---|---|---|
| 1 | Reviewer for `0040` | none written; untouched | **deferred, not reopened** | `HUMAN_REVIEW_DRAFT.md` and `0040` were not read or changed in this round; the draft is one of the two excluded files (its hash is unchanged) |
| 2 | O-22 design | [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md) | **design draft written**, awaiting the founder; implementation not approved; needs no migration | maps STP-01 to STP-05 and STP-08 (and, in the same family, STP-06 and STP-07) to the six dimensions; lists six policy values it does **not** set; **corrects my own earlier statement** that no design text existed (ADR-016 §3.4 has a proposed mechanism) |
| 3 | Event Catalog | [../EVENT_CATALOG.md](../EVENT_CATALOG.md) | **created**; three external-cancellation events `OFFICIAL`; late-success event `PROPOSED`; 76 audit actions and 6 outbox topics listed as `INVENTORY`, unreviewed | the inventory was produced by a search of `apps/api/src` for literals; it may be incomplete (stated in the document) |
| 4 | Evidence retrieval path | [EVIDENCE_RETRIEVAL_PATH_DESIGN.md](EVIDENCE_RETRIEVAL_PATH_DESIGN.md) | **design draft written**; retrieval limited by tenant and identity **cannot be met by the schema as it is**; IX-2 first, IX-3 after `0040`; TF1-B not to be built | no index exists in any migration (searched); the bound on the scan is a bound, not a guarantee |
| 5 | Verifying adapter research | [CARRIER_CANCELLATION_VERIFICATION_RESEARCH.md](CARRIER_CANCELLATION_VERIFICATION_RESEARCH.md) | **research done** for GHN and GHTK from their public documentation; `CARRIER_VERIFIED` still unreachable | read in the browser on 2026-12-04; **no call, no account, no test**; the status tables were read only in part |
| 6 | Shift table | section 10 of the retrieval design | **kept provisional**; nothing assigned or timed | no shift or on-duty data was found in the repository |
| 7 | Late-success event names | Event Catalog §6 | **PROPOSED**, not chosen | decided after TF1-B is complete |

## Y. Open items for the founder after round 9
1. **O-22:** the six values of section 5 of its design (window, limit and counter, audit of a refused step-up, other factors, no-TOTP behaviour, confirmation of the action's parameters).
2. **Adapter:** whether a read of the carrier's own API showing the waybill cancelled counts as `CARRIER_VERIFIED` (a policy choice), and the operational rule for a duplicate that was already picked up (neither carrier's API cancels after pickup, as documented).
3. **Event catalog:** whether the inventory is turned into official entries one by one or in groups, and whether a test that every emitted name is in the catalog is wanted.
4. **Index:** the size of the dataset on which IX-2 is verified, and when a plain `CREATE INDEX` on `audit_logs` may block writes.

---

# Round 10 (2026-12-04): the founder's decisions on Y1 to Y5 and what the repository says about them

**Scope stated by the founder.** Design decisions and acceptance criteria only. O-22 is **not** edited, no migration, no index, no database change, no staging, commit, push, pull request or merge without a separate approval. `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. Report if the six O-22 fields do not match the proposed values **before** recording them. This section is in the working tree only.

## Z. Y1: the six O-22 values — **not recorded**
The structure of the proposed values differs from the six policy fields and contradicts the existing design (a challenge with state against a stateless, no-token design; attempts per challenge against a per-user limiter; no limit on creating challenges). Full comparison and the choices for the founder: [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md), the Round 10 section. **No value was recorded as official; nothing in O-22 was changed.**

## AA. Y2: official carrier API as a source of `CARRIER_VERIFIED`, and the duplicate shipment already picked up

### AA.1 Decision (as given)
Accept the official carrier API as a source that can create the evidence level `CARRIER_VERIFIED`, **if**: the carrier, the waybill and the subject are identified correctly; the API returns the **final cancelled state**, not "request accepted" or "pending"; the response is **recent enough and authenticated**; and the result, the time, the request or reference id and a retrievable verification trail are stored.
For a duplicate shipment **already picked up**: keep both waybills and the evidence; stop the automatic operations concerned; move the case to `MANUAL_RECONCILIATION`; staff contact the carrier to ask for an intercept or return-to-sender as far as the carrier can; confirm a cancellation only with official evidence of the result; **no automatic cancellation, refund or change of the order state** without a suitable verification.

### AA.2 Findings against the research and the schema
1. **Correct carrier, waybill and subject.** Both carriers return the order identity in the read response (GHN: the order code and `client_order_code`; GHTK: `label_id` and `partner_id`), so a match on carrier code and waybill is possible. The "subject" (that this waybill is the duplicate and not the main one) is our own data and is not carrier-provided.
2. **Final cancelled state.** The documented cancelled states are GHN `cancel` and GHTK `-1`. **Whether they are final** (that a cancelled order cannot return to an active state) is **not stated in the pages I read**; the full status tables were not read (CR-4). A read that shows "cancelled" is therefore evidence of a state at that moment, not proof of finality, until the tables are read.
3. **Recent enough.** "Recent enough" needs a **value** (a maximum age of the response). **None was given and I set none.**
4. **Authenticated.** The calls use a token and TLS. **No response signature is documented** in the pages I read, and the authenticity of a webhook is unknown (CR-5). A polled read over TLS with our own token is the simpler claim.
5. **Stored fields.** Our own request id, the time, the carrier's status code and text, and the raw state can be stored. **A carrier-issued request or reference id was seen only for the GHTK cancel call (`log_id`); I did not see one in the read responses of either carrier.** If the read call returns none, that part of the condition cannot be met with a carrier id and must be met with our own.
6. **The duplicate already picked up: the schema cannot hold it as stated.** The row of a successful shipment is `SUCCEEDED` and **cannot move to `MANUAL_RECONCILIATION`** (the guard trigger forbids leaving `SUCCEEDED`; P-2). So "move the case to `MANUAL_RECONCILIATION`" has **no row to carry it** until the case table (IX-3) or a change of that trigger exists, both after `0040`. Until then the case lives only in the audit evidence and the provisional work list **cannot contain it**.
7. **"Stop the automatic operations concerned"** needs a flag that the operations read. I did **not inventory** which automatic operations touch a `SUCCEEDED` shipment (the tracking poll, the COD and remittance matching, notifications). That inventory is a step before the rule can be designed.
8. **Intercept or return-to-sender.** I did not read what either carrier offers for a parcel already picked up. The decision leaves it to staff "as far as the carrier can".
9. The refusal to cancel, refund or change the order state automatically agrees with the existing rule that refunds are refused while a cancellation is pending or unknown (ADR-016 U-4).

### AA.3 Acceptance conditions added
- **CV-1.** An entry with the level `CARRIER_VERIFIED` is produced only from a read that identifies the carrier, the waybill and the order, and returns a documented final cancelled state; a `pending` or "accepted" answer never produces it.
- **CV-2.** The entry stores the result, the time, our request id, the carrier's reference when one exists, and enough of the response to retrace the check; none of it contains a secret or a token.
- **CV-3.** A response older than the maximum age (a value for the founder) is refused.
- **CV-4.** For a duplicate already picked up: both waybills and their evidence are kept; the automatic operations on the second are stopped; no cancellation, refund or order-state change happens without a verification; a test fails on today's code (which would let the second row be overwritten).
- **CV-5.** The case appears in the work list, or the list says that it cannot (until IX-3).
All unbuilt and unrun.

## AB. Y3: the Event Catalog
### AB.1 Decision (as given)
List each **action** in an **Action Catalog**, each **topic** in an **Event/Message Catalog**, and each **domain event name** with its schema, producer, consumer and metadata. Grouping by domain is allowed for reading but not instead of the individual entries. **An automated test is required**: every event name emitted by a producer exists in the catalog; it detects an unregistered event, a duplicate definition, a missing schema and an incompatible payload. Actions and events are different kinds.

### AB.2 What was done and found
- [../EVENT_CATALOG.md](../EVENT_CATALOG.md) was **restructured** into the Action Catalog (section 5), the Event/Message Catalog (section 6) and domain events (section 7), with each name listed on its own line with its producer files, its consumer and its schema field. The producer, consumer and schema columns are filled **only by a search**; the meaning, the data keys and the owner are empty on purpose.
- **My first inventory was wrong and is corrected.** It had 76 actions and **6** topics; a wider search finds **90 actions and 34 topics**. The first search missed outbox topics passed as a positional argument and actions passed through helpers or ternaries. The new count is still **not guaranteed complete**.
- **No schema exists** for any action or topic today: the audit table has `data jsonb`, the outbox `payload jsonb`, and the payload is an object built at the call site. So "missing schema" and "incompatible payload" cannot be tested until a schema is written for each of the 124 names.
- **A scan of the source for literals cannot be the whole test**, as the miscount shows. A check at the two ports (`AuditLog.record`, `Outbox.enqueue`) sees every name that is really emitted; a typed list of names generated from the catalog makes an unregistered literal fail type-checking. The test design is **not chosen**; the catalog lists the options.
- **Open:** whether the three external-cancellation names are only actions (as designed) or also domain events. The founder said they enter the catalog with their name and meaning unchanged but did not state their kind.

### AB.3 Acceptance conditions added
- **EC-1.** Every action and every topic that the code emits is in its catalog, one entry each (a test at the ports and a scan).
- **EC-2.** No name has two definitions.
- **EC-3.** Every domain event entry has a schema, and a payload that does not match it fails a test.
- **EC-4.** The test fails when a new name is added to the code and not to the catalog (a negative control).
- **EC-5.** Actions are not forced to become events: an action in the Action Catalog needs no topic.
All unbuilt.

## AC. Y4: the benchmark for IX-2
### AC.1 Decision (as given)
At least **1,000,000 audit records**, at least **100 synthetic tenants**, the largest tenant with at least **100,000** records, with a **skewed** distribution, many event types and a **realistic time span**. To verify: tenant isolation and correct results; `EXPLAIN (ANALYZE, BUFFERS)`; before and after the index, p50 and p95; **concurrent audit writes**; no event lost, duplicated or out of order under the rules. If the 12-month load forecast is much larger than this dataset, the benchmark is increased before acceptance.

### AC.2 Findings
1. **A realistic time span cannot be produced through the normal insert path.** The audit trigger sets `occurred_at := clock_timestamp()`, overriding any supplied value (`0002_audit_outbox_functions.sql`), and computes `seq` and the hash chain under a per-tenant lock. So rows inserted normally all carry the time of the benchmark run. To get a span, the disposable test database would need a **test-only variant of the trigger that accepts the time** (and still computes the chain), which **differs from the production code path** and must be declared. The alternative is to accept a short span and test the time-bounded part of the query separately. Not decided.
2. **1,000,000 normal inserts are serial per tenant** (each insert takes the lock, reads the last row and computes a hash). The time that takes was **not measured**; it may be long. A faster load that skips the trigger would also skip the chain, and then `audit_verify_chain` could not be used to check order and integrity. This is a trade-off for the founder.
3. **No 12-month load forecast of audit volume was found in the repository** (I did not search every document). Without it I **cannot judge** whether 1,000,000 is enough, and the condition to enlarge the benchmark cannot be applied. The founder's forecast is needed.
4. A disposable PostgreSQL 16.16 provider exists (Windows and Docker); the benchmark fits it. **Nothing was run.**
5. The partial index of IX-2 (`WHERE action LIKE 'shipping.%'`) is used only by a query that carries a predicate the planner can prove implies it; the query must be written accordingly, and the plan must show it.

### AC.3 Acceptance conditions
- **BM-1.** The dataset meets the sizes above and its skew, event mix and (as far as the harness allows, point 1) time span are described.
- **BM-2.** RT-1 returns exactly the rows of the asked tenant and entity, in `seq` order, with no row of another tenant.
- **BM-3.** `EXPLAIN (ANALYZE, BUFFERS)` before and after shows an index scan on the new index and a bounded number of buffers; p50 and p95 are reported for both, over repeated runs.
- **BM-4.** Concurrent audit writes during the reads and during the build: no event is lost, duplicated or out of order; `audit_verify_chain` passes on every tenant.
- **BM-5.** If the forecast of the founder is much larger, the benchmark is enlarged and re-run before acceptance.
- **BM-6.** The harness differences from the production path (the trigger, point 1) are written next to the result.
Unrun.

## AD. Y5: audit write availability while the index is built
### AD.1 Decision (as given)
A disposable test may block. Development or staging may block in a controlled test. **Production must not block audit writes by default;** a maintenance window that blocks writes needs the founder's separate approval, a plan to preserve the audit and a recovery plan. **Prefer `CREATE INDEX CONCURRENTLY` if the migration tooling supports it.** Handle a failed build and an `INVALID` index. No audit event may be lost or silently skipped.

### AD.2 Findings
1. **The migration tooling does not support `CONCURRENTLY`.** The runner of ADR-018 (accepted) runs each migration **in one transaction**, and `CREATE INDEX CONCURRENTLY` cannot run inside a transaction. Using it means **a second kind of migration step that is not transactional**, which is a change of the runner and so of ADR-018 and needs its own ADR and the founder's approval. I did not design it.
2. **Without it, a production build blocks.** A plain `CREATE INDEX` takes a lock that blocks inserts into `audit_logs` while it runs. The audit insert is part of the transaction of every mutating use case, so **a blocked audit write means the business operation waits or fails** (it is not dropped). "No event lost" is then met by **failing the operation**, which is an outage of the writes. A `lock_timeout` would make it fail instead of waiting. The founder's default ("production must not block") is therefore **not satisfiable with the current runner**.
3. **A failed `CONCURRENTLY` build leaves an `INVALID` index.** Handling: check `pg_index.indisvalid` after the build, drop the invalid index and retry; never leave it in place (an invalid index is maintained but not used, which costs writes for nothing). This is a procedure to write with the second kind of step; it does not exist.
4. The index is numbered after `0040` (no gaps) and so waits for it anyway.

### AD.3 Acceptance conditions
- **IB-1.** In a disposable database, the build with writes blocked is allowed and its duration is measured.
- **IB-2.** In production the default path **never blocks** audit writes; any blocking path requires a recorded approval, a plan that preserves the audit, and a recovery plan.
- **IB-3.** If `CONCURRENTLY` is used, a failed build is detected (`indisvalid = false`), the invalid index is removed and the build is retried; a test forces a failure.
- **IB-4.** During the build, concurrent audit writes either complete or fail visibly; none is silently skipped (BM-4).
- **IB-5.** The runner change that allows a non-transactional step is decided in its own ADR before this is built.
Unbuilt and unrun.

## AE. Where each item stands after round 10
| Item | State |
|---|---|
| Y1, the six O-22 values | **reported, not recorded**; the choice is the founder's (O22 design, Round 10) |
| Y2, `CARRIER_VERIFIED` from the official API | accepted in principle; **gaps:** finality of the cancelled state, the maximum age, a carrier reference id, the stored fields; and **the duplicate case has no row to carry `MANUAL_RECONCILIATION` until IX-3** |
| Y3, the Event Catalog | restructured; **inventory corrected to 90 actions and 34 topics, still not guaranteed complete**; no schemas exist; test design not chosen |
| Y4, the benchmark | accepted; **a realistic time span is not possible through the normal insert path; the forecast is missing** |
| Y5, availability during the build | accepted; **`CONCURRENTLY` is not supported by the runner**, so the production default cannot be met without an ADR change |
| TF1-B | still **not to be implemented** |
| R evidence, `0040`, H1, `NO PUSH` | unchanged |

---

# Round 11 (2026-12-04): the founder's decisions on Y1 to Y7 and what the repository says about them

**Scope stated by the founder.** Policy and design only. No implementation of O-22, an adapter, the Event Catalog, the migration runner, IX-2 or IX-3 in a database; no staging, commit, push, pull request or merge without a separate permission. `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. Report the difference between the three O-22 options and the chosen values before recording. This section is in the working tree only.

## AF. Y1: O-22 — **not recorded**
The chosen direction ("reuse the existing step-up mechanism", no mechanism of its own) corresponds to option 2 of the Round 10 section; the chosen values (challenge TTL, attempts per challenge) correspond to option 1. They exclude each other, so **I did not map them and recorded nothing.** No general step-up mechanism exists in the code to reuse (O-22 is unbuilt). Details: [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md), Round 11. The security gap of a limit per challenge without a limit on creating challenges stays open.

## AG. Y2: the three external-cancellation names are domain events, not action identifiers
### AG.1 Decision (as given)
`shipping.external_cancellation_reported`, `shipping.external_cancellation_reference_recorded` and `shipping.external_cancellation_confirmed` are **official domain events** and are **not** also used as action identifiers. Actions and domain events must have separate identifiers. `CONFIRMED` is emitted only after a **verified final cancellation result**, never because staff asked for or reported a cancellation.
### AG.2 Consequences found
1. **My earlier designs wrote these names as audit actions** (sections J.2, K.3, Q and Round 7 to 10 of this file, and the first catalog). **Those parts are superseded on this point.** The Event Catalog (section 5.1 and 7.1) now lists them as domain events.
2. **The audit records of the staff operations have no identifier now.** The three names are taken. The records need **their own action identifiers; none was chosen, and I propose none.** This is a decision for the founder.
3. A domain event is carried by the **outbox**, whose payload **may not contain personal data**. The design of the payload must keep out the recipient's personal data and any free text taken as proof.
4. The outbox is at-least-once; a consumer may see an event twice. Nothing consumes these events yet. Who would consume them is not stated.
5. The relation between a domain event name and a topic name is **not decided** (the catalog, section 1).
6. The production rule of round 8 still holds: `confirmed` is refused in production until a real, tested adapter exists.

## AH. Y3: freshness of the carrier response for `CARRIER_VERIFIED`
### AH.1 Decision (as given)
At most **5 minutes** old at the time `CARRIER_VERIFIED` is recorded. Required: query the official API **directly**; **no cache**; the right carrier and waybill; the final state is cancelled; **if the API has a status timestamp it must be checked**; if it has none, the **contract must be proven** to give a live, uncached status, and **if that is not proven, only `CARRIER_REFERENCE_ONLY` is recorded**. `ACCEPTED` and `PENDING` are not a cancellation result.
### AH.2 What the public documentation says (read on 2026-12-04; nothing called)
- **Both carriers return a "last update" time of the order**, not the time of the response: GHN's order info has `updated_date` ("Last update time", ISO 8601); GHTK's status response has `modified` (the time of the last update of the order, a string in the form `YY-MM-DD hh:mm:ss`). I did not see a response-time field in either body.
- **Neither page I read says anything about caching** of the status read, one way or the other. So **the contract "live, uncached" is not proven for either carrier from what I read.** Under the founder's rule the highest level reachable today is `CARRIER_REFERENCE_ONLY`.
- GHN documents that a configuration change of its **webhook** takes about 15 minutes because GHN caches **that configuration**; that is about the webhook setup, not about the status read, and it does not answer the question.
### AH.3 The rule "check the timestamp" is ambiguous (for the founder)
The status timestamp says **when the order last changed**, not **when the answer was produced**. An order cancelled three hours ago has a last-update time three hours old even when the answer is fresh. Two readings, **I choose neither**:
- **(a)** The status timestamp must itself be within 5 minutes. That would **reject** any cancellation older than 5 minutes, including every real one that staff report later. It cannot be what is meant, but it is what the words say.
- **(b)** The freshness is measured by **our own request and response times** (and the HTTP `Date` header of the response if present), and the status timestamp is **checked for consistency** (not in the future, not earlier than the order was created, not before the time of the request to cancel) and **stored as evidence**.
Also needed: **whose clock**, and the tolerance between ours and the carrier's.
### AH.4 Acceptance conditions added
- **FR-1.** A `CARRIER_VERIFIED` entry is produced only from a request made **at recording time**, answered directly by the official API, with our request time and response time stored and **no more than 5 minutes apart from the recording time**.
- **FR-2.** No value from any cache of ours is used; a test shows a second read at recording time even when a recent result exists.
- **FR-3.** The carrier, the waybill (and, where the carrier returns it, our own code) in the response match the order; a response for another waybill is refused.
- **FR-4.** The final state is cancelled; `ACCEPTED`, `PENDING` or any other state produces at most `CARRIER_REFERENCE_ONLY`.
- **FR-5.** If the contract "live, uncached" is **not proven** for a carrier, no `CARRIER_VERIFIED` entry is possible for it. How it is proven (a documented guarantee, or a contract test against a sandbox that changes a status and reads it back at once) is a decision for the founder.
- **FR-6.** The status timestamp, if present, is stored; how it is checked follows the reading the founder chooses in AH.3.
All unbuilt and unrun.

## AI. Y4: a duplicate shipment already picked up
### AI.1 Decision (as given)
Move to `MANUAL_RECONCILIATION`; keep the evidence of **both** waybills; **stop retries and the creation of further related waybills**; staff contact the carrier for an intercept or return-to-sender if feasible; confirm a cancellation only when the carrier really verifies it; **no automatic cancelling, marking as cancelled, or refunding.**
### AI.2 What the schema does with it (read, not run)
1. **Two shapes of "two waybills" exist, and they differ.**
   - **Same export item** (a late success on the same row): the table keeps **one row per export item for ever** (`UNIQUE (tenant_id, export_item_id)`) and **one `SUCCEEDED` per item**. The second waybill **cannot be a second row**; it exists only in the carrier's system and in the audit evidence.
   - **Different export items of one order** (the order approved again in a new version): two rows, each possibly `SUCCEEDED`. The database has no rule against it.
2. **`MANUAL_RECONCILIATION` cannot carry the case when a row is already `SUCCEEDED`:** the guard trigger forbids leaving `SUCCEEDED` (P-2). The decision's step "move to `MANUAL_RECONCILIATION`" has **no row to apply to** until the case table (IX-3) or a change of that trigger exists, both after `0040`.
3. **"Stop retries and the creation of further related waybills"** is possible for a row **not yet final**: the claim already returns without a call for `MANUAL_RECONCILIATION`, and `restart` works only from `FAILED_RETRYABLE`. For a `SUCCEEDED` row nothing creates another waybill for the same item, because of the unique index; for **another export item of the same order** the existing rules do not know there is a duplicate under reconciliation, so **a new submission of that order could create another waybill**. Which rule would stop it is **not designed**.
4. Not automatic: nothing in the design cancels, marks or refunds; this agrees with the rule that refunds are refused while a cancellation is pending or unknown (U-4).
### AI.3 Acceptance conditions added
- **DS-1.** After a late success is detected for a waybill under reconciliation, no further carrier call that could create a waybill for that order runs until the case is closed (a test covering both shapes above; it fails on today's code for the second).
- **DS-2.** Both waybills and their evidence are kept and retrievable.
- **DS-3.** No code path marks a waybill cancelled, cancels, or refunds on its own.
- **DS-4.** `shipping.external_cancellation_confirmed` is emitted only after a `CARRIER_VERIFIED` result (FR-1 to FR-6).
- **DS-5.** The case is visible in the work list or the list says it cannot be (until IX-3).
Unbuilt.

## AJ. Y5: audit forecast for the benchmark
### AJ.1 Decision (as given)
**Invent no production figure.** Make **three scenarios, low, base and high**, from the **expected number of active tenants for each month** and the **audit events per tenant per day**. The benchmark has a minimum (1,000,000 records, 100 synthetic tenants, a largest tenant of 100,000) and the **final acceptance benchmark must reach `max(1,000,000, 2 × forecast high over 12 months)`**. State that it is a forecast and an assumption while there is no production telemetry.
### AJ.2 The model (no figure of mine in it)
Let \(t_m^s\) be the active tenants in month \(m\) (1 to 12) in scenario \(s\) (low, base, high), \(e^s\) the audit events per tenant per day, \(d_m\) the days of month \(m\). The records written in 12 months in scenario \(s\): \(R^s=\sum_{m=1}^{12} t_m^s \cdot e^s \cdot d_m\). If there is an existing table at the start, add its size. The acceptance benchmark is \(\max(1{,}000{,}000,\ 2\,R^{high})\).
| Input needed from the founder | Low | Base | High |
|---|---|---|---|
| Active tenants in each month 1 to 12 | 12 numbers | 12 numbers | 12 numbers |
| Audit events per tenant per day | 1 number | 1 number | 1 number |
**None of these numbers exists in the repository and I supplied none.** The founder also did not give the share of the largest tenant; the benchmark minimum says only that the largest has at least 100,000 records, and a forecast of the largest tenant would tell whether that is enough.
### AJ.3 What can be measured, to help the founder's assumptions (not run)
- **Audit rows per business operation**: run a controlled flow (for example the end-to-end or the load flow) on a **disposable** database and count the rows of `audit_logs` per order or per approval. That gives a yield per operation, **from a test, not from production.** Events per tenant per day then need an assumption about orders per tenant per day, which is the founder's.
- The 82 call sites of `audit.record` (Event Catalog, 8.3) show many kinds of event, but the **mix and the volumes are unknown**.
- I did **not** touch `lsc_dev` or any shared database.
### AJ.4 Acceptance conditions
- **FC-1.** The three scenarios are written with their inputs and labelled **forecast and assumption**, not production data, until telemetry exists.
- **FC-2.** The final benchmark size is computed by the formula above from the high scenario; the minimum of 1,000,000 still applies.
- **FC-3.** If telemetry later contradicts an assumption, the scenarios are re-issued and the benchmark re-derived.
Unbuilt.

## AK. Y6: the ADR for non-transactional migrations and concurrent indexes
Opened as a **draft, Proposed**: [ADR-019](../ARCHITECTURE_DECISION_RECORDS/ADR-019-non-transactional-migrations-and-concurrent-indexes.md). It records the founder's decisions (not the default maintenance window), proposes — **without deciding** — the marker for a non-transactional file, the session-level lock across segments, the failure state, the `INVALID` and `VALID` check, recovery after a crash, and "no success before the index is verified", and lists acceptance criteria MR-1 to MR-10 and six open questions. **Nothing was implemented or run.** It states that the PostgreSQL behaviour it relies on is from my knowledge of version 16 and **must be verified on a server** before acceptance. It changes the ADR-018 statement that a run is one transaction, which is why it is a new ADR.

## AL. Y7: the Event Catalog in YAML, JSON Schema 2020-12 and five CI tests
Recorded in [../EVENT_CATALOG.md](../EVENT_CATALOG.md), section 8, together with these **findings**:
- A **read-only TypeScript AST scan** found **82 call sites of `audit.record`** (75 with a literal, 4 with a choice of two literals, **3 with a variable**) and **30 of `outbox.enqueue`** (28 literal, **2 with a variable**). **Five** call sites would fail the rule "no dynamic names" and need a typed parameter; the four two-literal choices need a ruling.
- **My earlier inventories were wrong and are corrected:** four of the "topics" were handler keys of scheduled jobs; the counts are now 90 actions and 30 topics; completeness is still not proven.
- The payload test (JSON Schema validity) is **not a static check**; it needs a run or a validating port.
- **Not decided or not checked:** the YAML layout and the file path; the version and compatibility rules (policy values, none set); whether a JSON Schema 2020-12 validator and a YAML parser are listed dependencies of the repository.
- **Acceptance conditions:** the five tests of the founder, plus a negative control for each, and EC-1 to EC-5 of Round 10.

## AM. Where each item stands after round 11
| Item | State |
|---|---|
| Y1, O-22 | **reported, not recorded**; direction and values correspond to two different options |
| Y2, the three names | official **domain events**; **the audit action identifiers of the staff operations are unnamed**; earlier designs superseded on this point |
| Y3, freshness | 5 minutes accepted; **the "check the timestamp" rule is ambiguous; neither carrier's pages state that the read is live and uncached, so `CARRIER_VERIFIED` is not provable today** |
| Y4, duplicate picked up | accepted; **the same-row case has no row to hold `MANUAL_RECONCILIATION` and a second order version could still create another waybill** |
| Y5, forecast | method and formula written; **no figure supplied, and none exists**; the founder's inputs are needed |
| Y6, ADR | draft ADR-019 written (Proposed); nothing decided or built |
| Y7, catalog tests | designed; **five dynamic call sites today; no schemas; version rules undefined** |
| TF1-B | still **not to be implemented** |
| R evidence, `0040`, H1, `NO PUSH` | unchanged |

---

# Round 12 (2026-12-04): the founder's decisions that now have enough grounds, and the differences to report first

**Scope stated by the founder.** Design and documentation only. No implementation, database, migration, staging, commit, push, pull request or merge. `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. Report the differences between the document's options and the chosen directions **before** the decisions are updated. This section is in the working tree only.

## AN. Y1: O-22 — compared word for word
The text of options 1 and 2 was compared with the retained values (O22 design, Round 12). **Option 1 is the only one consistent with the retained values** (option 2 says V2 and V6 "have no meaning"; the founder kept them). **Recorded provisionally as option 1,** pending the founder's confirmation of: (i) that "existing general mechanism" means a general challenge mechanism built once and reused (my reading); (ii) the store for challenges (a table, after `0040`); (iii) a limit on creating challenges (C3). ADR-016 §3.4 and the tests STP-01..STP-08 are unchanged.

## AO. Y2: the three audit action identifiers — recorded as official
`shipping.external_cancellation.report`, `shipping.external_cancellation.record_reference`, `shipping.external_cancellation.verify`. They are kept separate from the three domain events. Checked: each matches the audit rule `^[a-z_]+(\.[a-z_]+)+$`; none equals an event name or an inventory name. **Difference reported:** the relation of action to event is **not one to one**: `verify` may end with no `confirmed` event when the verification fails or is insufficient. Recorded in the Event Catalog, section 5.1; the earlier designs that used the event names as actions are superseded.

## AP. Y3: freshness measured by the carrier's status timestamp — recorded, with the differences found
### AP.1 Decision (as given)
Use the **status-update timestamp from the carrier's own source** (`status_updated_at` or an equivalent field) to compute freshness, **not** the HTTP response time or the `Date` header alone. Maximum age **5 minutes** at the time of recording. If the API gives **no** status timestamp, require official documentation or a contract proving that the status is read **directly and not from a cache**, **and an integration test against the carrier's portal**; **a header alone is not proof**. If the grounds are missing, only `CARRIER_REFERENCE_ONLY` is allowed.
### AP.2 Differences between this and what the carriers publish (read on 2026-12-04; nothing called)
1. **Neither carrier has a field called a status timestamp.** GHN has `updated_date` and GHTK has `modified`; both are described as the time of the **last update of the order** ("Last update time"). Whether either is "an equivalent field" is **the founder's decision**; I have not decided. If neither counts, the path with no timestamp applies and both carriers fall to `CARRIER_REFERENCE_ONLY`, because no contract proof or portal test exists.
2. **The 5-minute rule measured on that timestamp means** that `CARRIER_VERIFIED` can be recorded **only within 5 minutes after the carrier last updated the order**. A cancellation that is older than 5 minutes **can never be verified**, however fresh our read is. In practice, verification must be triggered within 5 minutes of the carrier's change (a poll or a webhook), and a cancellation that staff report later than that stays `CARRIER_REFERENCE_ONLY` for good. This is the reading (a) of Round 11, AH.3. I record that it is the founder's choice and that **this is its consequence**; I do not change it.
3. **Format and clock problems that the rule must settle:** GHN gives ISO 8601 with a zone (`...Z`). GHTK's page describes `modified` in the form `YY-MM-DD hh:mm:ss` (the example shows four digits for the year) **with no time zone and a possibly two-digit year**. Without a stated zone the age cannot be computed correctly. Also not stated: the allowed difference between our clock and the carrier's, and what to do when the carrier's timestamp is **in the future**.
4. **A later change of the order may move the timestamp** (a fee or COD update refreshes "last update"); that would make an old cancellation look fresh. Whether a cancelled order can still be updated at the carrier was not read.
5. The integration test "against the carrier's portal" needs a sandbox and an account for each carrier; neither exists (CR-1, CR-2).
### AP.3 Acceptance conditions (replace FR-1 to FR-6 where they differ)
- **FT-1.** The age is computed from the carrier's **status timestamp**, and is at most 5 minutes at the time of recording; our own request and response times are stored but are **not** the freshness.
- **FT-2.** A timestamp with no zone, in the future, or unparseable gives no `CARRIER_VERIFIED`.
- **FT-3.** If the carrier gives no usable timestamp, `CARRIER_VERIFIED` needs both a documented or contractual proof of a direct, uncached read **and** a passing integration test against the portal; otherwise only `CARRIER_REFERENCE_ONLY` is recorded (a test of this fallback).
- **FT-4.** No cache of ours is used; the read is made at recording time. Carrier, waybill and a final **cancelled** state are checked; `ACCEPTED` and `PENDING` never produce it.
Unbuilt and unrun.

## AQ. Y4: a lock on creating waybills for the whole logical order — recorded, with the gaps found
### AQ.1 Decision (as given)
While a late success is unprocessed or a reconciliation is open, **lock the creation of any new waybill for all versions of the same logical order, across carriers**. The lock is released **only** when the reconciliation is `RESOLVED` with evidence and a clear decision. **No change of order version or of carrier may be used to get round the lock.**
### AQ.2 What I found against the repository (read, not run)
1. **Key of the lock.** My reading: the logical order is **`orders.id`**, so the lock is keyed by the tenant and the order, not by the export version or the carrier. `carrier_batch_results` carries `order_id` for every carrier. The founder did not define "logical order"; this is my reading.
2. **No state exists to hold the lock.** "A reconciliation is open" and "`RESOLVED`" have no stored state today. `MANUAL_RECONCILIATION` exists on a **non-final** row only. A late success on a `SUCCEEDED` row leaves no marker (P-2), so **a check that reads rows cannot see it**, and a check that reads audit events needs the index (P-1). A lock that **cannot be seen cannot be enforced**: this needs the case table (IX-3) or a column, both after `0040`.
3. **A resolution state and decision do not exist.** `RESOLVED` with evidence and a decision needs a record of the resolution; ADR-016 proposes `carrier_result_resolutions` and `ResolveCarrierOutcome`, **neither built**, and `ResolveCarrierOutcome` would itself need the step-up of O-22.
4. **Where it is enforced.** A check in the submission use case (under the order lock) can be written without a schema change **only** for the cases it can see (point 2). A database rule that makes the lock hold even if the code is bypassed would be a trigger on the insert of a carrier result, a migration after `0040`.
5. **A race that no lock closes.** The lock starts when the case is **detected**. A late success that has happened at the carrier but not yet been seen cannot stop a submission that is already under way. The window is the time between the late event and its detection.
6. **A false positive** (a late result that turns out to be harmless) blocks all submission for that order until a recorded resolution; the cost is an operational one that the founder accepted.
### AQ.3 Acceptance conditions
- **LK-1.** With a late success unprocessed or a reconciliation open for an order, **no** carrier call that could create a waybill runs for **any** version of that order, **for any carrier** (a test with two versions and two carriers; it fails on today's code for the second version).
- **LK-2.** Changing the order version or the carrier does **not** release or bypass the lock.
- **LK-3.** The lock is released only by a `RESOLVED` resolution that carries evidence and a decision; no timer or retry releases it.
- **LK-4.** The state is visible in the case list or the list says it cannot be (until IX-3).
- **LK-5.** A concurrent submission racing the detection either takes the order lock first and completes, or sees the lock and stops; no third outcome (a concurrency test).
Unbuilt.

## AR. Y5: the planning assumptions, and the pre-acceptance report
### AR.1 The founder's assumptions (preliminary; **not production telemetry**)
| | Low | Base | High |
|---|---|---|---|
| Tenants | 50 | 200 | 500 |
| Orders per tenant per day | 10 | 30 | 60 |
| Audit events per order | 8 | 12 | 16 |
| Other audit events per tenant per day | 10 | 20 | 40 |
| Platform events per day | 500 | 2,000 | 10,000 |
### AR.2 The arithmetic, checked
Per day = tenants × (orders × events per order + other events) + platform events; twelve months = per day × 365 (the same number of tenants for the whole year).
| | Per day | 12 months | The founder's figure |
|---|---|---|---|
| Low | 50 × (10 × 8 + 10) + 500 = 50 × 90 + 500 = 5,000 | 1,825,000 | 1.825M **matches** |
| Base | 200 × (30 × 12 + 20) + 2,000 = 200 × 380 + 2,000 = 78,000 | 28,470,000 | 28.47M **matches** |
| High | 500 × (60 × 16 + 40) + 10,000 = 500 × 1,000 + 10,000 = 510,000 | 186,150,000 | 186.15M **matches** |
| 2 × High | | 372,300,000 | 372.3M **matches** |
**Assumptions hidden in the figures:** the tenant count is the **same for all 12 months** (no growth from a smaller start, so each is an upper bound compared with a ramp); 365 days; the events per order (8, 12, 16) are **not checked against the code**.
### AR.3 Differences to report
1. **The tenant structure of the final benchmark is not stated.** The earlier minimum said "100 synthetic tenants" and "the largest tenant at least 100,000". At the High forecast the **average** tenant is about 372,000 records in 12 months (186.15M ÷ 500), and in the 372.3M benchmark about 3.7M if only 100 tenants are used. So the earlier per-tenant minimum is **below the average tenant of the forecast**, and the number of tenants for the final benchmark needs to be fixed (the forecast says 500 in High). I have not set it.
2. The 12-month figures are the records **written in 12 months**; if the table already holds records at the start, they add. There is no production data yet, so the starting size is zero.

### AR.4 The report the founder asked for before acceptance (storage, index build time, synthetic dataset) — **estimates, nothing was run**
**Storage.** From the columns of `audit_logs` (`tenant_id`, `seq`, `id`, `occurred_at`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `data`, `prev_hash`, `hash`): the fixed part (three uuids, a bigint, a timestamp) is 64 bytes; the two 64-character hashes are about 130 bytes; the three text names about 70 bytes; the row header and item pointer about 30 bytes. **The size of `data` is unknown** (it is `{}` for some actions and a few hundred bytes for others). So a row is roughly **0.3 to 0.7 KB**, before indexes. The primary key and the unique index on `id` add about 70 bytes per row. These are **estimates from the declared columns, not measurements**.
| Rows | Heap, roughly | The two existing indexes, roughly |
|---|---|---|
| 1,000,000 | 0.3 to 0.7 GB | about 0.07 GB |
| 28.47M (base) | 8 to 20 GB | about 2 GB |
| 186.15M (high) | 56 to 130 GB | about 13 GB |
| **372.3M (the benchmark)** | **110 to 260 GB** | **about 26 GB** |
A new index (IX-2) is extra; being partial it is a small part of that. **Whether the data fits where the benchmark would run:** the development machine has **26 GB free of 240 GB** (90 % used), so **the 372.3M dataset does not fit on this machine at all**, and not even the 186.15M one (56 to 130 GB) if the estimate is right. The Docker provider of the disposable database keeps its data directory on a **tmpfs** (ADR-018, S7a), that is, in memory, so it **cannot** hold a dataset of this size. The Windows provider writes to disk, with the free space above. **A benchmark of this size needs a separate machine or storage that does not exist in the repository's setup.**
**Time to build the index.** Not measurable without a run; it grows at least in proportion to the rows. A concurrent build reads the table twice and waits for older transactions, so it takes longer than a plain build. **I give no figure.** Method: build on 1M, 10M and 100M rows, record the times, and see whether the growth is linear before extrapolating to 372.3M. This is also where `CREATE INDEX CONCURRENTLY` (ADR-019) is measured.
**Generating the synthetic dataset.** Each insert goes through the audit trigger: it takes a per-tenant lock, reads the latest row of the tenant, and computes a hash. Inserts for one tenant are **serial**; inserts for different tenants can run in parallel. The rate is **not measured**, so the time for 372.3M rows is **unknown**. Loading around the trigger would skip the chain, and then `audit_verify_chain` could not check order and integrity; the trigger also **overwrites `occurred_at`**, so the time span of the data cannot be set (AC.2). Method: load 1M rows through the trigger, measure rows per second with one and with many tenants in parallel, and extrapolate.
**Not reduced.** The founder said not to lower the threshold. This report only says that **meeting 372.3M is not possible with the current setup** and what is missing: storage, a way to generate the time span, and a measured load rate.
### AR.5 Acceptance conditions
- **FC-1.** The scenarios are labelled forecast and assumption, not production data, until telemetry exists.
- **FC-2.** The final benchmark is `max(1,000,000, 2 × High)` = **372.3M** with the High inputs above; no figure is lowered.
- **FC-3.** The tenant count and the skew of the final benchmark are stated (open, AR.3 point 1).
- **FC-4.** The storage, index-build-time and generation-feasibility report is **kept up to date by measurement** (1M, 10M, 100M) before acceptance.
- **FC-5.** If telemetry contradicts an assumption, the scenarios are re-issued and the benchmark re-derived.
Unrun.

## AS. Y6: the rule for a choice between two literals — recorded
Recorded in the Event Catalog, section 8.3.1, with the reading of the four sites. **Differences reported:** (a) the `review.*` site has a payload that **differs by branch** through a conditional spread tied to the same condition as the name, which a static scanner does not see as one condition; it needs either a scanner that follows the shared condition, or the code split into two calls; (b) the `policy.*` payload includes a free JSON value, so its schema cannot be tight; (c) **no schema exists** for any of the four; (d) the **five** call sites that pass the name as a variable are **not** covered by this ruling and still fail "no dynamic names".

## AT. The six open questions of ADR-019
**Not decided.** They stay open until their content and options are compared in full. I set out the options and what each costs, with nothing chosen, in ADR-019, section 7.1.

## AU. Where each item stands after round 12
| Item | State |
|---|---|
| Y1, O-22 | **recorded provisionally as option 1** by the verbatim comparison; three confirmations pending |
| Y2, action identifiers | **official**; relation to the events is "may lead to", not one to one |
| Y3, freshness by status timestamp | recorded; **neither carrier has a field named status timestamp; the rule allows verification only within 5 minutes of the carrier's change; GHTK's timestamp has no zone** |
| Y4, lock for the logical order | recorded; **no state to hold it; no resolution record; a race remains; enforcement in the database needs a migration after `0040`** |
| Y5, assumptions | **arithmetic correct**; **the benchmark does not fit this machine (26 GB free of 240 GB); the Docker provider's data is in memory**; the tenant structure of the final benchmark is open |
| Y6, literal rule | recorded; the `review.*` site is hard; five variable sites still fail |
| ADR-019 | six questions not decided; options set out |
| TF1-B, `0040`, H1, `NO PUSH`, R evidence | unchanged |

---

# Round 13 (2026-12-04): decisions on the five items, the dependencies, and the differences with the documents

**Scope stated by the founder.** Design decisions only. No table, column, index or migration; **no benchmark is run**; no change to the O-22 implementation; no staging, commit, push, pull request or merge. `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. Report dependencies and differences first. This section is in the working tree only.

## AV. Y1: O-22 — **the principles do not close my three confirmations**
The three principles (reuse the general step-up; a successful TOTP re-entry at the time of the operation, enrolment not enough; a one-time proof bound to actor, tenant, permission, order or shipment and action, with policy managed centrally) were compared with the three confirmations I had asked for (that "existing" means a general mechanism built once; the store for challenges; the limit on creating challenges) and with options 1 and 2. **They do not answer the store or the limit, and answer the first only partly.** The option number stays as Round 12 recorded it, **option 1, provisional**, and **no new number is assigned.** A new point appeared: "policy managed centrally" can mean constants in the code or a platform-level store; the founder has not said which. Details: [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md), Round 13.

## AW. Y3: when `updated_date` and `modified` count as a status timestamp
### AW.1 Decision (as given)
`updated_date` and `modified` are accepted as **status timestamp** **only if the carrier's official contract proves that they mean the time the shipment's status last changed**; they are **not** assumed equal to `status_updated_at`. The timestamp must carry a **time zone or UTC offset**; a missing zone is **not guessed**. Future skew: **≤ 30 seconds** → age 0 and a **clock-skew warning** stored; **more than 30 seconds** → no `CARRIER_VERIFIED` (the text I received shows the second rule without its comparison sign, as "30 giây"; **I read it as "more than 30 seconds" and ask the founder to confirm**). Maximum freshness **5 minutes**. `observed_at` comes from a **synchronised server clock**.
### AW.2 What the carriers' contracts say (read on 2026-12-04; nothing called)
| | GHN | GHTK |
|---|---|---|
| The read field | `updated_date`: "Last update time" (ISO 8601) | `modified`: the last time the **order** was updated |
| **Does the contract prove it means the last change of the status?** | **No.** It says last update time, without saying that it is the status | **No.** It says the last update of the order, without saying that it is the status |
| Time zone or offset | the example ends in `Z` (UTC) | the form given has **no zone** |
**By the founder's own rule, neither field is accepted as a status timestamp today.** Both carriers therefore fall to the **no-timestamp path**: proof that the status is read directly and not from a cache, **and** an integration test against the carrier's portal. **Neither exists.** So **only `CARRIER_REFERENCE_ONLY` can be recorded for either carrier.**
**A different field exists in the push messages (not the read API):** GHTK's webhook documents `action_time` as the **time the order status was updated**, in ISO 8601, and its example carries an offset (`+07:00`). GHN's webhook payload has a `Time` field (an ISO value ending in `Z`); **I did not read its definition.** These are **webhook** fields. The founder's earlier rule for `CARRIER_VERIFIED` is a **direct query of the official API, not a cache**; a webhook is a push, and the authenticity of a webhook is unknown (CR-5). **Whether a webhook timestamp may serve as the status timestamp is a decision for the founder; I do not make it.**
### AW.3 Gaps in the rule
1. **"Synchronised server clock":** the code has a `Clock` abstraction and nothing in the repository checks or monitors time synchronisation; the hosting is undecided (Phase 10 Part B). Whether `observed_at` is the application clock or the database clock (`clock_timestamp()`) is not stated. **A guarantee of synchronisation is an operational dependency that does not exist yet.**
2. The 30-second tolerance is symmetric to the carrier's clock only in the future direction; a timestamp **older** than the age limit simply fails, as designed.
3. Staff's observation time and the carrier's last status change are different things; the 5-minute rule still means a cancellation older than 5 minutes at recording time can never be `CARRIER_VERIFIED` (Round 12, AP.2).
### AW.4 Acceptance conditions (supersede FT-1..FT-4 where they differ)
- **TS-A.** A field counts as the status timestamp **only** if the carrier's official contract says it is the time of the last change of the **status**; the contract reference is stored with the adapter. Otherwise the no-timestamp path applies.
- **TS-B.** A timestamp with no zone or offset is **refused**, never given a guessed zone.
- **TS-C.** The age is `observed_at − status timestamp`, where `observed_at` is from the synchronised server clock; a status timestamp up to 30 seconds ahead gives age 0 and stores a clock-skew warning; more than 30 seconds ahead gives no `CARRIER_VERIFIED`; an age above 5 minutes gives no `CARRIER_VERIFIED`.
- **TS-D.** Without a usable status timestamp, `CARRIER_VERIFIED` needs the documented proof of a direct, uncached read **and** a passing integration test against the portal; otherwise only `CARRIER_REFERENCE_ONLY` (a test of the fallback).
Unbuilt and unrun.

## AX. Y4: a durable hold on reconciliation, keyed by tenant and logical order
### AX.1 Decision (as given)
A **durable reconciliation state in the database**, keyed by **`tenant_id` + `logical_order_id`**, **independent of the order version**. States: **`CLEAR`, `OPEN`, `RESOLVED`**. The late-success evidence and the `OPEN` state are written **in the same transaction**, under **the same coordinating lock as every path that creates a waybill or retries**. **The audit log is not scanned as the source of truth of the lock.** **Every version of the same logical order and every carrier is blocked while `OPEN`.** The database is **not** said to be able to recall an external request already sent before the late success was found; such a case is kept as evidence and treated as **a risk of a duplicate waybill**. Design only; no schema or migration is permitted.
### AX.2 What this settles, from my earlier findings
1. **It removes the lock's dependence on an index.** P-1 (retrieval) no longer decides whether the lock can be seen; **the lock reads one row** by tenant and order. The case of a late success on a `SUCCEEDED` row (P-2), which had no marker, **now has one**: the hold row.
2. **It answers LK-2 and the race note** in the way I had stated it: the lock starts at detection, and the in-flight request is kept as evidence (AQ.2 point 5).
3. The evidence retrieval path ([EVIDENCE_RETRIEVAL_PATH_DESIGN.md](EVIDENCE_RETRIEVAL_PATH_DESIGN.md)) still needs IX-2 for **reading the evidence**, but no longer for **eligibility** or for the **work list**, which can read the hold rows.
### AX.3 Differences and dependencies (reported)
1. **`logical_order_id` does not exist.** No column or table has that name. My reading is that it is **`orders.id`**; the founder has not confirmed. Whether **merging orders** (the consolidation proposals in the export specification) changes which orders are one logical order was **not read**; if an order is merged into another, a hold on the first must still apply to the second, which is not stated.
2. **It is a new tenant table (or columns), so it waits for the migration after `0040`:** a tenant column, a unique key on tenant and logical order, a composite foreign key to `orders`, row-level security, grants and a test classification (CLAUDE.md). I created nothing.
3. **One row per order holds only the current state.** `CLEAR`, `OPEN`, `RESOLVED` describe now; **several cases over time** need a history, which is the case table of IX-3. Whether the hold **is** the case table, or a small table beside it, is **not stated**. **Transitions are not stated either:** `RESOLVED` back to `OPEN` when a new late success arrives; whether `CLEAR` is a row or the absence of a row; whether `RESOLVED` releases the lock exactly as `CLEAR` does (the founder said only that the lock is released when the case is `RESOLVED` with evidence and a clear decision).
4. **"The same coordinating lock for every path" needs an inventory.** The paths that create a waybill or retry include the dispatch (`shipping.dispatch_started`, `shipping.retry_started`), the claim and restart in `SubmitApprovedItem`, and the follow-up call; I did **not** list them all. The lock must be taken by each, and **in an order consistent with ADR-016's lock order** (batch → version → orders, R-10 and O-14). A hold row taken after the order row is one more lock to prove deadlock-free (a concurrency test, like CNF-10).
5. **Enforcement in the database, in addition to the code.** The existing rules that matter (the approval guard DB-4, DB-6) are triggers. A trigger on the insert of a carrier result that refuses when the hold is `OPEN` would hold **even if a new code path forgets the lock**. **Not decided.** Without it, the hold is only as good as every caller.
6. **Who sets `RESOLVED`, and with what evidence, is not defined.** The resolution record (`carrier_result_resolutions`) and the action `ResolveCarrierOutcome` are proposals of ADR-016, not built, and the resolution would need the step-up of O-22. **No permission for it is named.** The permission `shipments.reconciliation.record_external_cancellation` records a cancellation; it is **not** the permission to resolve.
7. **The in-flight case** is as stated by the founder; the design must define how it is kept: the evidence of both waybills and the time of detection, with the case marked as a duplicate risk. Not designed in detail.
### AX.4 Acceptance conditions (replace LK-1 to LK-5 where they differ)
- **HD-1.** A durable row keyed by tenant and logical order holds `CLEAR`, `OPEN` or `RESOLVED`, independent of the order version.
- **HD-2.** The late-success evidence and the move to `OPEN` are written in **one transaction**, under the coordinating lock, with the audit event.
- **HD-3.** While `OPEN`, **no carrier call that could create a waybill runs for any version of the order or any carrier**, on **every** creating or retrying path (a test per path); changing the version or the carrier does not bypass it.
- **HD-4.** The lock never reads the audit log (a test that fails if it does).
- **HD-5.** `RESOLVED` is set only with recorded evidence and a decision; nothing releases it by timer or retry.
- **HD-6.** A submission racing the detection either completes before the hold exists, with its evidence kept as a duplicate risk, or sees the hold and stops (a concurrency test; no third outcome).
- **HD-7.** The lock order with the existing locks is proven free of deadlock.
- **HD-8.** Negative controls: each test fails on today's code.
Unbuilt and unrun.

## AY. Y5: the synthetic benchmark
### AY.1 Decision (as given)
**500 tenants:** 350 with 100,000 records, 100 with 500,000, 40 with 2,500,000, 10 with 18,730,000; **372.3 million** records in all; entirely synthetic. The full benchmark runs in a **dedicated, isolated benchmark environment**, with **the same PostgreSQL major version and a configuration representative of production**; **not** on `lsc_dev`, a local PostgreSQL 19, a production database or ordinary pull-request CI. CI runs only a small **smoke or regression dataset**. The full benchmark runs **separately, before IX-2 is accepted**. Record: the machine, PostgreSQL, storage, CPU, RAM, I/O, index build time, query p50 and p95, and correctness.
### AY.2 Checks
- **Arithmetic:** 350 × 100,000 = 35,000,000; 100 × 500,000 = 50,000,000; 40 × 2,500,000 = 100,000,000; 10 × 18,730,000 = 187,300,000; **total 372,300,000**; tenants 350 + 100 + 40 + 10 = **500.** Correct.
- **Against the forecast:** the High forecast has 500 tenants, and 372.3M ÷ 500 = 744,600 records per tenant on average, which is **twice** the High average of 372,300 (the 2 × High rule). Consistent.
- **Skew:** the 10 largest tenants (2 % of the tenants) hold 187.3M records, **50.3 %** of the total. This is the founder's synthetic assumption; the forecast figures do not say that the largest tenant is 18.73M.
### AY.3 Dependencies and differences (reported)
1. **The environment does not exist.** There is no dedicated benchmark machine, storage or host in the repository's setup, and hosting is undecided (Phase 10 Part B). The storage needed was estimated in Round 12 (AR.4) as **110 to 260 GB of heap plus about 26 GB of indexes**, an estimate from column widths, not a measurement.
2. **"The same major version as production":** the repository states **PostgreSQL 16+** (system architecture and database design) and tests on **16.16**; **no production major version is fixed.** The benchmark's version cannot be matched to production until production's is stated. **I did not choose one.**
3. **"A configuration representative of production":** no production configuration exists to be representative of.
4. **The smoke or regression dataset has no size.** The founder gave none; I set none.
5. **The time span of the data** still cannot be set through the normal insert path, because the audit trigger overwrites `occurred_at` (Round 10, AC.2). In the benchmark environment a **test-only variant of the trigger** would be needed and must be **declared as a difference from the production path**.
6. **The generator is code that does not exist** (it must write 372.3M rows through the audit chain, in parallel across tenants), and the load time is unmeasured. Writing it is an implementation and is not permitted now.
7. **Which PostgreSQL** for the first measurements of rate and index time (1M, 10M, 100M) is not stated; the disposable servers of the repository are 16.16, on this machine with 26 GB free.
### AY.4 Acceptance conditions (replace FC-3, FC-4 where they differ)
- **BE-1.** The dataset is the 500-tenant distribution above, synthetic, totalling 372.3M.
- **BE-2.** The full run happens only in the dedicated isolated environment, on the same PostgreSQL major version and a production-representative configuration, **never** on `lsc_dev`, a local PostgreSQL 19, a production database or ordinary CI.
- **BE-3.** CI runs only a smoke or regression dataset (size to be set by the founder).
- **BE-4.** The run records the machine, PostgreSQL version and settings, storage, CPU, RAM, I/O, the index build time, query p50 and p95 before and after, and correctness (isolation, order, no loss or duplicate, `audit_verify_chain`).
- **BE-5.** The differences between the benchmark's path and the production path (the trigger variant) are written next to the result.
- **BE-6.** IX-2 is not accepted until the full run has passed.
Unrun.

## AZ. Y6: the `review.*` site is split by branch
Recorded in the Event Catalog, section 8.3.2. **Differences reported:** (1) the names are **audit actions**, not events, although the founder's text says "event name"; (2) the ruling names **only** `review.*` and **does not say whether** the other three two-literal sites are also split or stay allowed under the Round 12 rule; (3) the split is a code change and is not made. After a split each call has one fixed payload shape, so the scanner can check the schema per branch.

## BA. Dependencies, in one place
| Item | Waits for |
|---|---|
| The hold table, the permissions, the case table, IX-2, IX-3, any migration | the review and approval of `0040` (the reviewer search is deferred) |
| `CARRIER_VERIFIED` | a status timestamp that the contract proves (or a proof of an uncached read and a portal test), real adapters, sandbox accounts, a synchronised clock |
| The step-up for external cancellation | O-22: the confirmations (i), (ii), (iii) and the meaning of "managed centrally" |
| The 372.3M benchmark | an isolated environment of 150 to 300 GB or more, a data generator, the production PostgreSQL major version, the smoke dataset size |
| The `review.*` split | a code change, not approved |
| TF1-B | the hold, the evidence path, the indexes, all designed and verified |

## BB. Where each item stands after round 13
| Item | State |
|---|---|
| Y1 | **three principles recorded; they do not close confirmations (i), (ii), (iii); no new option number**; "managed centrally" is undefined |
| Y3 | recorded; **neither carrier's field qualifies today**; GHTK's has no zone; a webhook timestamp is a possible source and needs the founder's decision; the symbol of the skew rule is to be confirmed |
| Y4 | recorded; **removes the lock's dependence on the audit index**; `logical_order_id` undefined; transitions undefined; resolver permission undefined; migration after `0040` |
| Y5 | recorded; arithmetic correct; **no environment, no production version, no generator, no smoke size** |
| Y6 | recorded for `review.*`; **scope of the other three sites unsettled** |
| TF1-B, `0040`, H1, `NO PUSH`, R evidence | unchanged |

---

# Round 14 (2026-12-04): decisions R1 to R10 and the differences with the structure and the ADRs

**Scope stated by the founder.** The decisions allow updating the design and the ADR **within the approved scope**; they do not allow implementation. No challenge table, no change to the database or CI, no test run, no migration, no staging, commit, push, pull request or merge. `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. Report the differences with the two O-22 options before the option number is official. This section is in the working tree only.

## BC. R1 to R5: O-22
Recorded in [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md), Round 14. **Option 1 corresponds by the word-for-word comparison; the official number is pending the founder's acknowledgement of eight differences (D1 to D8)**: the check, the consumption and the mutation in one transaction (D1) is in neither option text exactly; a new per-actor, per-tenant limit (D2); the scope of the 3 issuances (D3); the source of the rolling-window count (D4); the replay step stays shared (D5); lock order (D6); the exact text of ADR-016 to rewrite (D7); a recorded policy version (D8). The challenge table waits for `0040`.

## BD. R6: authentication of a carrier webhook
### BD.1 Decision (as given)
A shared secret is accepted **only** as an **HMAC or an equivalent signature over the raw body**, with **replay protection, timestamp validation, constant-time comparison and secret rotation**. A static shared-secret header alone is **not** enough. A fingerprint built from carrier + waybill + status + time is **not** a provider event id; it may be used only as a **local de-duplication fingerprint** when the provider gives no event id.
### BD.2 Against what the two carriers document (read on 2026-12-04; nothing called)
- **GHTK:** the callback is a request to a URL that carries a `hash` query parameter chosen by the partner; no signature of the body is documented. **A secret in the URL is not an HMAC over the body.**
- **GHN:** the webhook configuration allows **custom headers** ("if your endpoint needs an auth token or routing metadata"), a **static header**; no body signature is documented, and the documentation tells the receiver to de-duplicate on order code, type and time (no event id).
- **Neither carrier gives a provider event id.**
**Result: neither carrier's documented mechanism meets R6.** Unless a carrier provides a body signature (not documented in the pages I read), **no webhook path can reach `CARRIER_VERIFIED`**, and a webhook can serve only as a trigger for a **live query**, whose answer, with `updated_date` or `modified`, still cannot reach `CARRIER_VERIFIED` (round 13, AW.2). I did not look for undocumented features.
### BD.3 What a webhook endpoint would need (design only)
A new endpoint for carriers (none exists: the only webhook endpoint is `webhooks/:provider` for social sources; carriers are polled); a **raw body** captured before parsing; the signature check; a timestamp window; a per-carrier secret with rotation; a **local de-duplication fingerprint** table (a new table, a migration after `0040`); tenant resolution from the waybill. All unbuilt.
### BD.4 Acceptance conditions
- **WH-1.** A webhook without a valid signature over the raw body is refused, with a constant-time comparison.
- **WH-2.** A webhook outside the timestamp window, or replayed, is refused.
- **WH-3.** A secret can be rotated with an overlap period (the policy value is not set here).
- **WH-4.** A local fingerprint is stored as such and is **never** presented as a provider event id.
- **WH-5.** A webhook that fails any of these never produces `CARRIER_VERIFIED`.
Unbuilt.

## BE. R7: the resolver role
### BE.1 Decision (as given)
A **system-defined role** `carrier_reconciliation_resolver`, **assigned per tenant**, holding `shipments.reconciliation.read_evidence` and `shipments.reconciliation.resolve`. It does **not** automatically hold `shipments.reconciliation.record_external_cancellation`. Resolving stays **privileged** and needs O-22. Assigning the role needs the **proper tenant administrative authority**.
### BE.2 Differences with ADR-016 (exact text)
1. **ADR-016 already defines this role, with a different permission.** O-15 (line 733): the role holds **only `carrier.reconciliation.resolve`**, assigned to **no current member**. O-13 (line 674): the permission is `carrier.reconciliation.resolve`, privileged. The founder's role holds **`shipments.reconciliation.resolve`** and **also `shipments.reconciliation.read_evidence`**. **Two names for the resolve permission, and "only one permission" against two.** The founder did not say whether `shipments.reconciliation.resolve` **replaces** `carrier.reconciliation.resolve` (ADR-016 uses the namespace `carrier.*`; the founder chose `shipments.*` in round 7) or is a **second** permission.
2. **Eligibility and separation of duties, unmentioned.** O-17 (line 675): only `shop_owner` and `shop_manager` are eligible; never assigned automatically; the resolver differs from the result's creator, the dispatch requesters, the File B starter and the reconciliation requester (O-13). O-34 (line 741): no member holds both `carrier_file_submitter` and `carrier_reconciliation_resolver`. **R7 says none of this.** I record that **these ADR-016 rules stand unless the founder supersedes them**; I do not drop them.
3. **Two resolve actions.** `ResolveCarrierOutcome` (ADR-016 X-6) resolves a **row** in `MANUAL_RECONCILIATION` or `MANUAL_SUBMITTING`. The new resolve acts on the **hold** of a logical order. Whether the **same role and permission** cover both, or the hold's resolve is a different action, is **not stated.**
4. **Granting the role** needs a safe single-role grant that keeps the member's other roles (O-15, O-20): **proposals, not built.** "The proper tenant administrative authority" is not named (which role or permission).
5. **A new system role and two permissions are rows added by a migration** (`permissions`, role templates) and must be mirrored in `PERMISSIONS` and `rbac.test.ts`; they wait for `0040`.
6. **Privileged** means a holder must have TOTP enrolled; the step-up needs O-22 and so the permission is inactive until O-22 is built.
### BE.3 Acceptance conditions
- **RR-1.** The role carries exactly the two named permissions and not `record_external_cancellation`; a test fails if the third is added.
- **RR-2.** Resolving needs O-22 step-up and tenant scope; a user without the permission is refused.
- **RR-3.** The role is assigned only by a deliberate act of a member with the proper tenant authority, never automatically, and assigning it never removes the member's other roles.
- **RR-4.** The eligibility and separation-of-duties rules that the founder confirms (O-17, O-13, O-34) hold in the use case and, where ADR-016 says so, in the database.
Unbuilt.

## BF. R8: how the primary shipment is represented
### BF.1 Decision (as given)
A result row is **not required** to represent the primary waybill. The resolution must store the **carrier identity, the waybill, the identity of the submission attempt, the evidence, and the choice of the primary waybill.** **No fake result row** is created and the evidence of the other waybill is **not deleted**. **No resolution** without sufficient evidence.
### BF.2 Findings
1. This **removes the obstacle** I reported in round 13 (a second waybill has no result row; the row of a `SUCCEEDED` result cannot change its waybill): the choice lives in the resolution record.
2. **It does not give the choice an operational effect.** The `shipments` table is created from a result (`result_id NOT NULL`, `waybill NOT NULL`), and tracking and COD reconciliation read those shipments. A primary waybill recorded only in the resolution has **no shipment**, so **tracking and COD for it are not covered.** The decision does not say **what reads the resolution's choice** downstream. If the second waybill is chosen as primary, nothing in the current structure follows it.
3. **The resolution is a new record** (ADR-016 proposes `carrier_result_resolutions` for `ResolveCarrierOutcome`; it is not built). Whether the same table serves both resolve actions is not stated (BE.2 point 3).
4. **"The identity of the submission attempt"** needs something to identify an attempt. Today `carrier_batch_results` has an `attempts` counter on one row per export item, and the `client_order_code` is fixed per export item; **an attempt has no id of its own.** For the late waybill the attempt identity would be the counter value and the time; whether that is enough is not stated.
5. All of it is a new table, so it waits for `0040`.
### BF.3 Acceptance conditions
- **PS-1.** The resolution stores carrier, waybill, the attempt identity, the evidence and the primary choice, and refuses to resolve without sufficient evidence.
- **PS-2.** No result row is invented; no evidence of the other waybill is deleted or hidden.
- **PS-3.** What the primary choice drives downstream (tracking, COD reconciliation) is stated and tested, or the list says that it drives nothing yet.
Unbuilt.

## BG. R9: an ADR for the PostgreSQL versions of CI
### BG.1 Decision (as given)
Open a **new ADR** to adjust **only** the "PostgreSQL 16 only" decision of ADR-018. It keeps **PostgreSQL 16 as a required CI leg** and adds **PostgreSQL 18 as a required CI leg after a transition gate**; **PostgreSQL 19 is not required.** It does **not** rewrite ADR-018's history, does **not** change the CI workflow, does **not** grant production deployment, and does **not** touch `0040`.
### BG.2 What was done and found
Drafted as [ADR-020](../ARCHITECTURE_DECISION_RECORDS/ADR-020-postgresql-18-ci-leg.md), **Proposed**, and listed in the ADR index. It states the founder's decisions and **sets out, without deciding**, the points the decision leaves open:
- **"Transition gate" has no criteria.** The founder named the gate but not what passes it. I list candidate criteria as **proposals** (not set).
- **The pins.** ADR-018 pins the Docker image by digest to 16.16 and the code checks the server number `160016`; "the latest supported minor of 18" has to be a **pin that is updated by a reviewed change**, not a floating tag. The Windows provider uses an EDB 16.16 zip; **whether an 18 binary of the same kind exists and is acceptable is not checked.**
- **The documents that say "PostgreSQL 16+"** (system architecture, database design, discovery) would need to say 18 as the target.
- **Two legs** double the disposable-database time of the jobs that use it; the cost was not measured.
- **Tests that assume 16** have not been run on 18.
- **`lsc_dev`** (19) stays outside.
### BG.3 Acceptance conditions: in the ADR, section on verification.

## BH. R10: the five producer call sites with a variable name
### BH.1 Decision (as given)
Refactor **all five** producer call sites so that the event name is **a literal directly at the call site**, **one call for each branch if the names differ.** Every literal is in the catalog, the payload fits its schema, the AST scanner recognises every branch, and a test covers each branch. **No variable alias, dynamic name, concatenation or runtime lookup.**
### BH.2 Scale and consequences (read, not changed)
| Site | Callers that pass a name | What the refactor means |
|---|---|---|
| `orders/application/use-cases.ts`, the `finish` helper (lines 27, 28) | **7** | the helper takes `action` and `topic` as parameters and writes both the audit record and the outbox message; with the rule it **cannot take them as parameters**: each caller writes its own audit call and enqueue call with literals (about 14 literal call sites), or the helper is split so that it no longer records |
| `payments/application/use-cases.ts`, the `finish` helper (lines 38, 40) | **4** | the same, about 8 literal call sites |
| `shipping/application/followup.ts`, a local `audit(action, data)` closure (line 126) | **3** | three direct calls |
So **five sites become about 25 literal call sites.** This **excludes** the typed-parameter alternative that I had proposed (a helper whose parameter is a typed list of registered names): it is a "variable alias" under the founder's rule. Risks: much repeated code, and the shared steps of the helper (refresh, view, the common payload) would have to be kept equal by a test, not by structure. **A code change; not made.**
### BH.3 Acceptance conditions
- **VN-1.** The AST scan finds **no** `audit.record` or `outbox.enqueue` whose name is not a string literal at the call site, and none that chooses between names in one expression.
- **VN-2.** Every literal is in the catalog; every payload matches its schema; each branch has a test.
- **VN-3.** The refactored callers keep their behaviour (the existing order and payment suites pass: not run here).
Unbuilt.
**Event Catalog:** section 8.3 is updated (the three remaining two-literal sites are split by the same rule as `review.*`; the five variable sites are refactored to literals).

## BI. Where each item stands after round 14
| Item | State |
|---|---|
| R1 to R5, O-22 | recorded; **option 1; official number pending acknowledgement of D1 to D8**; challenge table waits for `0040` |
| R6, webhook authentication | recorded; **neither carrier's documented mechanism meets it**; no webhook path to `CARRIER_VERIFIED` |
| R7, resolver role | recorded; **conflicts with ADR-016 O-13, O-15, O-17 and O-34 on the permission name and its contents; the ADR-016 rules stand unless superseded** |
| R8, primary shipment | recorded; **no operational effect downstream; no attempt id** |
| R9, PostgreSQL ADR | draft ADR-020 written, **no gate criteria**; ADR-018 and the CI workflow unchanged |
| R10, five sites | recorded; **about 25 literal call sites; excludes the typed-parameter option**; not changed |
| TF1-B, `0040`, H1, `NO PUSH`, R evidence | unchanged |

---

# Round 15 (2026-12-05): the two resolver roles (one BLOCKED), `both`, and the primary-shipment reference

**Scope stated by the founder.** Documentation and design only. No change to a permission, a role, a table, code, CI or a database; no migration; nothing is run. **O-15, O-17, O-13 and O-34 are not modified, silently or otherwise.** `0040` HELD, H1 HIGH and open, `NO PUSH`, R evidence not cited. This section records decisions given after Round 14 and supersedes the parts of Round 14 that it names.

## BJ. The two roles and their permissions
### BJ.1 Decision (as given)
Design **two distinct system roles**:
1. **`carrier_reconciliation_resolver`**: `shipments.reconciliation.read_evidence` and `shipments.reconciliation.resolve`.
2. **`carrier_outcome_resolver`**: `carrier.reconciliation.resolve`.
No permission is granted **directly** to an individual user outside the **O-15-approved role grant and revoke path**. **O-15, O-17, O-13 and O-34 are not modified silently.** Before registering `carrier_outcome_resolver`, O-15 is to be inspected; **if O-15 does not permit the role or the grant path required, the permission is marked BLOCKED and the conflict is reported; it is not bypassed.** **Neither role automatically receives `shipments.reconciliation.record_external_cancellation`.** Earlier in the same decision series the founder made `shipments.reconciliation.resolve` (the hold) and `carrier.reconciliation.resolve` (`ResolveCarrierOutcome`) **two independent permissions, no alias, no inheritance.**
### BJ.2 Result of the inspection of ADR-016 (read; ADR-016 not edited)
**`carrier.reconciliation.resolve` in the role `carrier_outcome_resolver` is BLOCKED.** O-15 does not permit the role or the grant path:
1. **O-15** (ADR-016 line 733) creates **two** roles: `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (**only `carrier.reconciliation.resolve`**). `carrier_outcome_resolver` is **not one of them**; and the content the founder gives to `carrier_reconciliation_resolver` (two `shipments.*` permissions, not `carrier.reconciliation.resolve`) contradicts "only `carrier.reconciliation.resolve`".
2. **O-24** (line 738): `carrier.reconciliation.resolve` exists **only** in `carrier_file_submitter` and `carrier_reconciliation_resolver` (the permission **only** in the resolver role), and the proposed trigger on `role_permissions` refuses it on any other role.
3. **O-34** (line 741, and "Mutual exclusion" in 3.6): both dedicated roles map to the exclusive group `carrier_duty`. A new role outside that group lets one member hold `carrier_file_submitter` and `carrier_outcome_resolver`, which breaks the separation of duties that O-13 and W-2 intend. Bringing it into the group means changing O-34.
4. **O-17, O-27, O-29, O-31 and the table of "Single-role grant and revoke (O-20)":** the grantor and recipient rules exist only for the two O-15 roles. **No rule exists for `carrier_outcome_resolver`.** And `GrantMemberRole` and `RevokeMemberRole`, the approved path, are **not built** ("after O-20 is built and tested", O-24).
5. **The exclusivity trigger of O-24 covers only the two permissions it names.** `shipments.reconciliation.resolve` and `shipments.reconciliation.read_evidence` would not be protected from being given to a custom role.
6. **Self-revocation rules** (O-33, O-35, O-38) name only the two O-15 roles.
**Conclusion: no change is made.** Unblocking needs a **new decision of the founder** (a new ADR or a new record that amends the named clauses). Until then `carrier.reconciliation.resolve` has **no approved role** in which it can be granted. `shipments.reconciliation.resolve` and `read_evidence` in `carrier_reconciliation_resolver` is also **not covered by O-15's wording** and is in the same position, **pending the same decision.**
### BJ.3 Round 14, BE: what is superseded
- BE.2 point 1 (whether `shipments.reconciliation.resolve` replaces or adds to `carrier.reconciliation.resolve`) is **answered: it adds; the two are independent.**
- BE.2 points 2, 3 and 4 (the ADR-016 rules, the two resolve actions, the grant mechanism) stand and are **sharpened by BJ.2**.
### BJ.4 Acceptance conditions
- **RB-1.** Each role carries exactly its permissions; **neither** carries `shipments.reconciliation.record_external_cancellation`.
- **RB-2.** No permission reaches a user except through the approved role grant and revoke path; a direct grant is refused.
- **RB-3.** The founder's decision unblocking `carrier_outcome_resolver` (and settling the content of `carrier_reconciliation_resolver`) exists as a new record before either role is registered.
- **RB-4.** The mutual exclusion covers every role that carries a permission of the File B or resolve duties, in the use case and in the database.
- **RB-5.** The exclusivity of permissions to roles covers all the permissions named here.
Unbuilt.

## BK. `both`: unresolved
The founder's decision names a rule "paid-in-full → `both`" for the COD of a shipment. **Its meaning is unresolved, and no COD formula is invented and `both` is not implemented as a financial calculation until its enum definition and its consumers are verified.**
**What I looked for (read-only):** an enum, constant or column with the value `both` in the migrations, the API source, the web source and the documents. **I found none.** `FINANCIAL_AND_COD_RULES` and `CLAUDE.md` state: partial deposit gives the remaining merchandise balance; **fully paid gives COD 0** (`FULLY_PAID`, `final_cod = 0`), "cannot be changed by configuration". **A rule that says paid-in-full gives `both` is not found, and it differs from "fully paid gives 0".** No change is made.

## BL. A canonical reference to the primary shipment
### BL.1 Decision (as given)
Design a **canonical, persistent primary-shipment reference, independent of `carrier_batch_results` and `carrier_result_imports`.** The logical model preserves: `tenant_id`, `order_id`, `submission_attempt_id`, `carrier_id`, `waybill`, `source_evidence_id`, `resolution_id`, `selected_by`, `selected_at`. **No fake result row. The financial ledger is not changed by the selection.** Earlier in the series: **one primary shipment per hold at a time; a change of the selection is stored as an audited decision;** the primary identity (**carrier, waybill and submission attempt**) is what tracking and carrier callbacks use; delivery, return, cancellation and customer support use the same identity; **a secondary shipment is reconciliation evidence only and is not an active shipment**; the **COD amount is the snapshot of the submission chosen as primary**; the financial balance and the payment ledger stay the financial source of truth; **the selection does not change the money collected or due**.
### BL.2 The logical model, field by field, against what exists (read)
| Field | What exists today | Gap |
|---|---|---|
| `tenant_id` | every tenant table has it | none |
| `order_id` | `orders.id` (the logical order, by the founder's decision) | none |
| `submission_attempt_id` | **no entity.** A submission is one row per export item, with an `attempts` counter | **no id exists for an attempt**; it must be defined (the late waybill has no row at all) |
| `carrier_id` | `carrier_code` (`GHN` or `GHTK`, a text with a CHECK) and `shipping_account_id` | the name `carrier_id` is not what exists; whether it is the code or the account is **not stated** |
| `waybill` | text on `carrier_batch_results` and on `shipments` | none |
| `source_evidence_id` | audit events have a uuid `id`; no evidence table exists | what the id points to (an audit event, or a future case or evidence table) is **not stated** |
| `resolution_id` | **no resolution table** (`carrier_result_resolutions` is a proposal of ADR-016) | depends on a table that does not exist |
| `selected_by` | `users.id` | none |
| `selected_at` | a timestamp | none |
`carrier_result_imports` **exists** (migration `0030`); `carrier_batch_results` exists (`0027`); the independence from both is a design property, not a missing piece.
### BL.3 Conflicts between the decision and the structure, and the open points
1. **`shipments` is built from a result.** `shipments.result_id` is `NOT NULL` and `waybill` is `NOT NULL` (`0029_shipments.sql`). Tracking, delivery, return and the COD reconciliation read `shipments`. **If the late waybill is chosen as primary, it has no result row and so no `shipments` row**, and the decision "downstream steps use the primary identity" has **nothing to run on** until a new path creates or links a shipment from the reference, or the constraint changes. Both are a migration and a design after `0040`. **No fake result row is allowed**, so the structure must change, not be worked round.
2. **"Carrier callbacks" do not exist.** Carriers are **polled**; the only webhook endpoint is for social sources. A rule that carrier callbacks use the primary identity has no callback to apply to.
3. **The readers of the waybill are not inventoried.** Which code reads `carrier_batch_results.waybill` or `shipments` (tracking poll, COD and remittance matching, notifications, the screens) was not listed; the move to the primary identity needs that list.
4. **A change of the selection after the hold is `RESOLVED`:** the hold's transitions allow `RESOLVED` back to `OPEN` only for a new late success or contradictory evidence. Whether a change of the primary selection reopens the hold, or is a new audited decision inside `RESOLVED`, is **not stated**.
5. **The COD snapshot** of the chosen submission is the frozen `final_cod` of the version it was sent under (`cod_sent` on its result). For the same-row case the snapshot is the same as the first submission's. For a submission under another version it differs. The selection changes **only which snapshot is referred to**, never the ledger.
6. **`both`** (BK) is unresolved; no COD rule depends on it here.
7. All of it is a **new table** (tenant column, unique key, composite foreign keys, row-level security, grants, test classification) and waits for `0040`. Nothing was created.
### BL.4 Acceptance conditions
- **PR-1.** The reference stores the nine fields; **one active primary per hold** (a unique rule); a change of selection is a new audited decision, never an overwrite.
- **PR-2.** No result row is invented and no evidence of the other waybill is deleted or hidden.
- **PR-3.** The selection never changes the payment ledger or the financial balance (a test that the ledger is unchanged after a selection).
- **PR-4.** What tracking, delivery, return, cancellation and support read is the primary identity; a secondary shipment is never shown or treated as active (a test per reader, once the readers are inventoried).
- **PR-5.** The COD of the order after the selection equals the snapshot of the selected submission and the existing rules (deposit gives the remaining merchandise balance; fully paid gives 0), unless the founder defines `both`.
- **PR-6.** `submission_attempt_id` is defined and stable for a late submission that has no result row.
Unbuilt and unrun.

## BM. The challenge quota (D3) — pointer
Recorded in [O22_STEP_UP_DESIGN.md](O22_STEP_UP_DESIGN.md), Round 17: 3 newly issued challenges per `(actor_id, tenant_id, policy_id)` in a rolling 15 minutes, shared by the protected orders of the tenant and policy; a reused unexpired challenge for the same binding is not a new issuance; separate from the 5 verification attempts per challenge.

## BN. Where each item stands after Round 15
| Item | State |
|---|---|
| `carrier_outcome_resolver` and `carrier.reconciliation.resolve` | **BLOCKED**: O-15 does not permit the role or the grant path; O-15, O-17, O-13, O-34 not modified |
| `carrier_reconciliation_resolver` with the two `shipments.*` permissions | **not covered by O-15's wording**; pending the same founder decision |
| `both` | **unresolved**; no enum found; no formula invented |
| Primary-shipment reference | designed logically; **`shipments` is result-bound; no attempt id; no resolution table; no carrier callbacks** |
| D3 | corrected in the O-22 design |
| `0040`, H1, `NO PUSH`, R evidence | unchanged |
