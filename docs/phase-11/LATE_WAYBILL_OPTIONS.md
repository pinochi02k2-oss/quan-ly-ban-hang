# Keeping a late waybill: options for the founder (hold decision "keep")

Status: **Decided by the founder on 2026-12-21: option B, Q1–Q12 as recommended (§8a).** Design only: no code, migration or ADR text was changed. The ADR-016 amendment text (K-1 … K-8, proposed in `ADR-016_LATE_WAYBILL_AMENDMENT_PROPOSAL.md`) was approved on 2026-12-21 and is in ADR-016 §3.6. Implementation waits for the acceptance of Phase 11 (Q12). Every name below is a **proposal**: tables, columns, statuses, routes, audit actions, outbox topics and test IDs (`LWK-xx`).
Date: 2026-12-20. Source: `FOUNDER_DECISIONS_NON_CODE.md` D5. Method: two designers (A and B) each wrote one option, then critiqued the other's, then answered the critique. The chair compared the results and wrote this document. Each factual claim was read from the code at `c02fe58`; nothing was run.

## 1. The problem

A hold (`order_holds`, migration 0052) opens when a person reports a **late carrier success** (`POST /orders/:id/hold-reports`, H-1). The carrier really created a waybill W1 for an order. LSC had recorded that send as failed (row R1, `FAILED_FINAL` with a verified absence), or the order also has another live row R2, possibly with its own waybill W2.

Today the hold resolution (`ResolveHold`, `POST /orders/:id/hold-resolution`, H-6) has two decisions: `EXTRA_WAYBILL_CANCELLED` and `NO_DUPLICATE`. Neither creates or changes a carrier row. The missing third decision is **keep W1**. Two cases need it:
- the W1 parcel has already been picked up and cannot be cancelled (S4);
- the seller simply wants W1 delivered.

Without this decision such a hold can only stay OPEN for ever. That is the safe side, but the order is stuck.

Why it is hard (read from the code, not run):
- `carrier_batch_results` allows one row per export item and one row per client code, for ever (`0027_carrier_results.sql:30-31`). The client code is derived from the export item (`resolution.ts:235`, E-2). W1 was created for R1's client code, so it fits on R1 and on no other row.
- R1 is `FAILED_FINAL`. `FAILED_FINAL` has no waybill (`0027:38`) and is terminal (`0040_function_relation_qualification.sql:59-61`; ADR-016 T-7). `SUCCEEDED` is also terminal (`0040:56-58`).
- `shipments.result_id` is `NOT NULL` (`0029_shipments.sql:30`). A shipment exists only for a carrier row, and tracking, remittance and COD checks all run on shipments.
- The founder's decision BL (`ADR-016_T6_TF1_OPTIONS.md` §BL.1) asks for "a canonical, persistent primary-shipment reference, **independent of `carrier_batch_results`**", with "**No fake result row**", the ledger unchanged, and COD equal to the snapshot of the chosen submission (PR-1 … PR-6).

Invariants every option must keep:
- one live carrier row per order (0041);
- no carrier call without an APPROVED, current item (DB-4 and DB-6, `0040:48-87`);
- immutable submission and shipment facts;
- audit and outbox in the same transaction;
- the COD rules (`FINANCIAL_AND_COD_RULES.md`: deposit ⇒ remaining merchandise balance; fully paid ⇒ 0; only `OrderFinancialCalculator` computes money);
- the hold's own rules (H-3 … H-6, A-5, A-6, O-25).

Scenarios used to test both options:
- **S1.** R1 FAILED_FINAL (wrongly) with W1 at the carrier, and R2 SUCCEEDED with W2 in a later version. Keeping W1 means a person cancels W2 at the carrier, and W2 must stop being the active parcel.
- **S2.** R1 FAILED_FINAL with W1 at the carrier, and no other live row.
- **S3.** R2 was REQUESTING or UNKNOWN when the hold opened (`duplicateRisk`, `order-hold.ts:67`).
- **S4.** W1 is already picked up.
- **S5.** The order was paid, in full or in part, after R1's snapshot.

## 2. Shared ground (both designers agree after the debate)

- **A new route and use case**, not a third value on the existing route, because a controller calls exactly one use case. `ResolveHold` stays unchanged.
- **Permission and step-up are reused:** `shipments.reconciliation.resolve` (role `carrier_reconciliation_resolver`) and the protected action `shipment_hold_resolve`, bound to the order. The full separation of duties of A-5 and H-3 applies, with `NO_ELIGIBLE_RESOLVER` when nobody else could act (O-25). Operators are refused.
- **Lock order of Round 27:** step-up, role lock shared, order `FOR UPDATE`, hold `FOR UPDATE`, carrier rows by id, audit last. Neither option locks a version, because the version would come after the order and break Round 27.
- **Refusals instead of guesses.** KEEP is refused, and the hold stays OPEN:
  - while another row of the order is unsettled (REQUESTING, UNKNOWN, MANUAL_*, or FAILED_RETRYABLE outside the C-2 rule of amendment C-2): S3;
  - while another waybill has not been shown to be cancelled at the carrier: S1;
  - when both parcels are moving. "Keep both" is out of scope in this package. AI.1 (keep the evidence of both waybills, stop further waybills) and BK (the COD rule `both` is undefined) are the context, not a decision on it (Q5).
- **The source row may really have reached the carrier.** `last_sent_at` alone is not enough: `markSent` runs before `createOrder` (`submit-approved-item.ts:152-167`), so a row that failed with a `VALIDATION:` error or with an adapter-declared pre-send error (W-1, C-2) also has it, and nothing reached the carrier. Proposed rule: KEEP is allowed only for a row with `uncertain_at` set (a possibly accepted send, R-12), or one whose W1 a carrier lookup finds.
- **The waybill.** It must be one reported in an event of the current case (`WAYBILL_NOT_REPORTED`). Today the report stores its evidence as a free-form payload (`order-hold.ts:19`, "stored as is"), so the package must add a structured waybill and carrier field to the report event before this check can exist. It must also be used on no carrier row and no shipment (`WAYBILL_IN_USE`; `waybillInUse` reads only carrier rows today, `pg-carrier-result.repository.ts:146-148`).
- **Evidence grade.** Before deciding, look W1 up by R1's client code if the adapter can (`findByClientCode`, `submit-approved-item.ts:182`). FOUND with the same waybill grades the evidence `CARRIER_LOOKUP`. Otherwise it is `OPERATOR_STATEMENT`, a person's statement. Both are RC-5 grades (`ADR-016_T6_TF1_OPTIONS.md:220`), and RC-5 says only the carrier grades count as "verified". Letting an `OPERATOR_STATEMENT` create a shipment is therefore a founder decision (Q3). FOUND with another waybill is refused (`LATE_WAYBILL_MISMATCH`).
- **Who states `cod_accepted`.** With `CARRIER_LOOKUP` it is the carrier's answer. With `OPERATOR_STATEMENT` the resolver enters it from the carrier portal, as a decimal string, never computed. It becomes the shipment's `cod_amount` and is marked unverified in the audit record. If no value is visible, it defaults to R1's `cod_sent`, also marked unverified.
- **Cancellation of W2 is an attestation, not a recorded cancellation.** K.1 says "no success may be recorded without the carrier's confirmation" (`ADR-016_T6_TF1_OPTIONS.md:265`). So KEEP never emits `shipping.external_cancellation_confirmed` (DS-4). This is the same standard H-6 already accepts for `EXTRA_WAYBILL_CANCELLED`.
- **COD (S5).**
  - W1's COD is R1's frozen snapshot (`cod_sent`), plus what the carrier shows it accepted (`cod_accepted`).
  - If the live COD from the calculator differs from the snapshot (a string comparison, no arithmetic), KEEP is refused with `409 COD_CHANGED_SINCE_SUBMISSION` unless the resolver acknowledges the difference. Then `POST_SUBMISSION_FINANCIAL_CHANGE` opens through the existing N-2 path.
  - `cod_accepted ≠ cod_sent` gives `CARRIER_COD_MISMATCH`.
  - The ledger is never written (PR-3).
  - Example: total 800,000, deposit 200,000, `cod_sent` 600,000; the customer later pays the rest. The live COD is 0, so KEEP needs the acknowledgement, and an exception then asks staff to change the COD at the carrier or to refund.
- **The secondary parcel W2 stays as evidence** and is still tracked. Every "active" reader must ignore it:
  - follow-up candidates;
  - the remittance import (a new line outcome `NOT_PRIMARY`) and the outstanding list;
  - `RecordShipmentOutcome`: a returned duplicate is not a customer risk event;
  - privacy `openOrders`;
  - the dashboard's delivered COD;
  - `CheckPostSubmissionChange.forOrder` (`tracking.ts:186`).

  Designer B listed 23 readers of `shipments` with file and line, found by grep; A accepted the list. The list itself is not in this repository (§9), so it has to be redone and checked when the package is planned.
- **Not solved by either option:** a send already accepted at the carrier that LSC has not seen (HD-6); an adopted order cannot be sent again through LSC (as with any SUCCEEDED row today); the R-13 switch stays off (H-5).

## 3. Option A: correct R1 itself ("late adoption" on the carrier row)

**Idea.** W1 is the answer to the request R1 really sent: same export item, client code, account and `cod_sent`. So R1 moves from `FAILED_FINAL` to `SUCCEEDED` with W1, through one guarded step. The shipment is then created as today by the `carrier.item_succeeded` consumer, with `late: true` (`apps/api/src/worker.ts:99-106`).

**Data (one migration, 0055):**
- a new append-only table `carrier_late_adoptions`: R1, R2, W1, `cod_accepted`, the evidence files and grade, the resolver and the step-up step, with RLS and composite FKs;
- two set-once columns on `carrier_batch_results`: `late_adoption_id` on R1 and `superseded_by_adoption_id` on R2;
- the one-live index of 0041 rebuilt as `WHERE status <> 'FAILED_FINAL' AND superseded_by_adoption_id IS NULL`, with a blocking preflight.

In the revised version (after B's critique) R2 **stays SUCCEEDED** with the marker, instead of a new status `SUPERSEDED`. That follows T-9 step 3a ("the carrier result row stays SUCCEEDED") and avoids a new status value in about 16 files.

**Guards:**
- `carrier_batch_results_guard` gets one new exit: `FAILED_FINAL → SUCCEEDED` only with a late adoption.
- SHD-08 (`apps/api/test/temp-shadowing.test.ts:229-234`) forbids any migration after 0040 from redefining that function. A proposes a new function `carrier_batch_results_guard_v2`, with SHD-08 and the SHD-01 … 07 checks re-pointed to it **openly**, and a test that the trigger is bound to it.
- An insert guard on the adoption, with the SoD backstop covering every row of the order.
- A deferred constraint trigger: no adoption commits without the hold's RESOLVED event of the same case.

**Use case:** `KeepLateWaybill` at `POST /orders/:id/hold-resolution/late-waybill`.

**Effect:**
- S2 is locked for free: R1 is live again, so the 0041 index and every existing gate block a new submission.
- `shipments` keeps its shape.
- Four places that define "live" as `<> 'FAILED_FINAL'` must also exclude the superseded R2: `pg-export.repository.ts:267`, `pg-carrier-result.repository.ts:76`, `pg-file-b-start.repository.ts:53`, `pg-order-hold.repository.ts:53`. The read-only preflight `packages/db/src/preflight-0041.ts:28` uses the same predicate and changes too.

**Size (revised):** 1 migration, about 26 files, 10–13 working days, plus an independent review of the `_v2` guard.

### B's critique of A, and A's answers
| # | B's critique | A's answer |
|---|---|---|
| 1 | FAILED_FINAL stops being terminal; T-7 says it is settled (ADR-016 l.1061). "MR2 FOUND is a precedent" is misleading: a resolution acts only on MANUAL_RECONCILIATION or MANUAL_SUBMITTING rows, which are not final (`resolution.ts:157`, `0050:137-139`); FOUND then makes such a row SUCCEEDED. No path today leaves FAILED_FINAL | Accepted in part. MR2 is a precedent only for "a person's evidence makes a row SUCCEEDED"; leaving FAILED_FINAL is new in kind. **Needs the founder** |
| 2 | BL asks for a reference independent of `carrier_batch_results`; PR-1's later change of selection becomes impossible | Accepted, not fixable. **Needs the founder** |
| 3 | A new status `SUPERSEDED` contradicts T-9 step 3a and breaks the row's Zod enum (`pg-carrier-result.repository.ts:46`) before the terminal list at `submit-approved-item.ts:91` | Accepted. `SUPERSEDED` dropped; R2 stays SUCCEEDED with a marker |
| 4 | The `_v2` name slips past the SHD-08 regex (`_` is a word character, so `\b` does not match), and the trigger then runs a function the SHD tests no longer check | Accepted. Tests re-pointed and a binding test added; the change is made openly |
| 5 | Missed readers (follow-up, remittance, dashboard, privacy, shipment list) would show W2 as active | Accepted. B's reader list adopted |
| 6 | `CreateShipment` fails for ever if W1 is already a shipment waybill | Accepted. `WAYBILL_IN_USE` also checks shipments |
| 7 | `OTHER_PARCEL_MOVING` relies on LSC tracking, which can lag (ADR-016 l.486); a concurrent `CreateShipment` for R2 could slip past | Partly. The `FOR UPDATE` on R2 conflicts with the shipment insert's key lock; "R2 has no shipment yet" is refused `SHIPMENT_PENDING`; tracking is refreshed before deciding, but some lag remains |
| 8 | A FAILED_FINAL row from a `VALIDATION` failure was never sent and must not be kept | Accepted (in §2 for both options) |
| 9 | Rebuilding the 0041 index changes what "live" means and needs a new preflight and a fresh run of the ONE tests | Accepted |
| 10 | Size is 10–14 days, not 7–10 | Accepted: 10–13 |

## 4. Option B: leave carrier rows alone (adoption record plus an adoption-origin shipment)

**Idea.** No carrier row is inserted or updated:
- R1 stays FAILED_FINAL without a waybill;
- R2 stays SUCCEEDED (the T-9 step 3a precedent);
- the keep is recorded in a new append-only table `late_waybill_adoptions`. This is the canonical primary-shipment reference of BL.1, with the source row, the attempt identity (PR-6: row, attempt count, `last_sent_at`), carrier, waybill, `cod_sent` snapshot, `cod_accepted`, evidence and resolver. It allows one adoption per order;
- the same transaction inserts a shipment whose origin is the adoption.

**Data (one migration, 0055):**
- the adoption table with RLS, composite FKs and `forbid_mutation`;
- on `shipments`: `result_id` becomes nullable, with `origin` (`CARRIER_RESULT` | `LATE_WAYBILL_ADOPTION`) and `adoption_id`, under an exactly-one-of CHECK;
- `NOT_PRIMARY` added to the remittance line outcomes, and `SECONDARY_SHIPMENT_MOVED` to the shipment exception kinds.

**How the order stays locked** (the central point, because in S2 the order has no live carrier row):
- the 0052 trigger function `carrier_batch_results_hold_guard` is redefined to refuse a new carrier row or a restart into REQUESTING when the hold is OPEN **or** the order has an adoption;
- the hold's move to RESOLVED and the adoption commit together, so no reader sees an unlocked moment;
- the code gates (`SubmitApprovedItem`, File B start, the result import) and the export snapshot's `ALREADY_SUBMITTED` read the same fact.

SHD-08 does not cover `carrier_batch_results_hold_guard` or `shipments_guard`, so B touches neither the DB-4/DB-6 guard nor the 0041 index.

**Guards:**
- an insert branch on `shipments_guard`: today the trigger is `BEFORE UPDATE` only (`0029:80`), a finding;
- the adoption insert guard, with the SoD backstop;
- a deferred constraint trigger: a RESOLVED event with decision KEEP cannot commit without its adoption;
- a guard against a later carrier row reusing an adopted waybill.

**Use case:** `AdoptLateWaybill` at `POST /orders/:id/hold-resolution/keep-late-waybill`.

**Size (revised):** 1 migration, about 18 API files and 5 web files, 9–12 working days. The insert check for ordinary (`CARRIER_RESULT`) shipments is about one more day, split into its own change, because the test fixture `test/support/world.ts:188` inserts shipments directly.

### A's critique of B, and B's answers
| # | A's critique | B's answer |
|---|---|---|
| 1 | Two sources of truth: R1 says FAILED_FINAL, R2 says SUCCEEDED with W2, for ever. Carrier-row readers (the hold's in-flight list, `liveForOrder`, dashboard `carrierResultsByStatus`, version status, order screens) tell the old story | Partly accepted. The rows stay as history, as BL.1 and T-7 require; the readers show the adoption beside them. A reader that forgets it stays a residual risk |
| 2 | B said W1 cannot be looked up, but `findByClientCode` exists (`submit-approved-item.ts:182`) | Accepted. Lookup grade added (in §2) |
| 3 | `CANCELLED_AT_CARRIER` records a person's claim as a cancellation, against K.1, U.1 and DS-4 | Accepted. Renamed `CANCELLATION_ATTESTED`; no `external_cancellation_*` event |
| 4 | The "written in this transaction" `xmin` test (pattern of `0050:80`) would refuse rows written in a savepoint | Accepted. Replaced by deferred constraint triggers (no SAVEPOINT exists in `apps/api/src` today) |
| 5 | The `shipments_guard` redefinition does not pin `search_path` or qualify relations; its new insert check on ordinary shipments may break a fixture | Accepted. Pinned and qualified; the ordinary-shipment insert check is split out |
| 6 | A nullable `result_id` ripples through TypeScript, Zod, OpenAPI and web types, and duplicates `CreateShipment` logic | Partly. The ripple is real; one shared `shipmentFacts` function avoids the duplicate |
| 7 | Counting the adoption only for the source version (F-7) lets a rebuilt version be approved, then refused at dispatch | Accepted. The adoption always counts for `ALREADY_SUBMITTED` |
| 8 | KEEP passes silently when the live COD differs; the COD exception is opened inline, not by the outbox path N-2 names | Accepted. Acknowledgement required; exception through the outbox |
| 9 | No database SoD backstop; locking shipments adds a new, unproven lock rank | Accepted. SoD backstop in the style of `0050:148-157`; shipments are read only, relying on the unique keys and the order lock |
| 10 | "One adoption per order for ever" means a third waybill can never be kept | Kept as a stated v1 limit |
| 11 | Size is 9–12 days, not 7–10 | Accepted |

## 5. Comparison
| Criterion | A: correct R1 | B: adoption record |
|---|---|---|
| Carrier rows | R1 FAILED_FINAL → SUCCEEDED; R2 gets a marker | untouched |
| BL.1 "independent reference, no fake row" | **departs**: the reference is the carrier row (the founder must accept) | **meets** "independent of `carrier_batch_results`" and "no fake row"; meets PR-1 only in part (one adoption per order, no later change of selection in v1) |
| `shipments.result_id NOT NULL` (BL.3 point 1; H-6 and D5 wording) | kept | made nullable: a change BL.3 point 1 foresees, but it amends H-6 and D5 as written |
| T-7 "FAILED_FINAL is terminal" | **amended** | unchanged |
| DB-4/DB-6 guard function | replaced by `_v2`; SHD-08 amended | not touched |
| 0041 one-live index | rebuilt with a new predicate and preflight | unchanged |
| Definition of "live" / "carrier-locked" | "live" changes (excludes superseded R2) | "carrier-locked" = live row **or** adoption |
| Lock in S2 (no other row) | free: R1 is live | new: hold-guard trigger plus code gates read the adoption |
| `shipments` shape | unchanged | `result_id` nullable, `origin`, `adoption_id` |
| Readers to change | the four "live" predicates plus the secondary-shipment readers | the secondary-shipment readers plus the gates that read the adoption |
| Later change of the primary waybill (PR-1) | impossible (terminal) | not in v1; possible later with a new table |
| Version status after keep | drifts by one item (no version lock) | drifts by one item (no version lock) |
| Main residual risk | a bug in the core guard weakens DB-4's companions; reviewers may refuse SHD-08's amendment, which would block A entirely | a future reader forgets the adoption and shows the old story |
| Size | 1 migration, ~26 files, 10–13 days | 1 migration, ~23 files, 9–12 days (+1 split out) |

## 6. Recommendation of the chair: **option B**, with A's improvements already folded into §2

Why:
1. **It stays closer to what the founder already decided.** BL.1 asks for a reference independent of `carrier_batch_results` and no fake result row; T-7 makes FAILED_FINAL terminal. A needs both reversed. B keeps both. It still needs amendments: H-6 and D5 as written (KEEP creates no carrier row, and `shipments.result_id` becomes nullable), the definition of "carrier-locked", and a v1 limit on PR-1 (no later change of selection).
2. **It leaves the most important guard alone.** A must replace the DB-4/DB-6 trigger function and amend SHD-08, the test that exists to stop exactly that. A mistake there weakens "no carrier call without an approved, current item", the rule CLAUDE.md calls hard-coded. B changes only the hold guard and the shipments guard.
3. **Its risk is the more visible one.** B's main risk, a reader that ignores the adoption, shows up as a wrong screen or a remittance line marked for review, and the per-reader tests (LWK-05/06) catch it. A's main risk sits in a trigger.
4. **The sizes are close** (9–12 days against 10–13). A's one real advantage, the free S2 lock, costs B only one extra condition in a trigger it already owns.

What B must carry from the debate (all already accepted by B):
- the evidence-grade lookup;
- the COD acknowledgement;
- the attestation wording;
- deferred triggers instead of `xmin`;
- the database SoD backstop;
- no lock on shipments;
- the adoption always counted for `ALREADY_SUBMITTED`;
- the source row really sent;
- `WAYBILL_IN_USE` across shipments.

When to choose A instead: if the founder prefers one record of truth per parcel (the carrier row) over BL's independent reference, and accepts T-7 and the SHD-08 change.

## 7. What the founder would approve (for option B)
> The final text and numbering are in `ADR-016_LATE_WAYBILL_AMENDMENT_PROPOSAL.md` and supersede the list below. There, "one adoption per order" is K-4.7, secondary shipments are K-7, and K-8 lists what does not change.
An **ADR-016 amendment** (proposed items K-1 … K-8, written only after approval):
- **K-1.** The decision `KEEP_LATE_WAYBILL` and its route; KEEP creates no carrier row and changes none. This amends H-6's sentence "needs a carrier row to be created or changed" and D5.
- **K-2.** "Carrier-locked" means a live carrier row **or** an adoption (§3.3 point 1 of ADR-016).
- **K-3.** Permission and step-up reused (`shipments.reconciliation.resolve`, `shipment_hold_resolve`); A-5, H-3 and O-25 unchanged.
- **K-4.** Preconditions: no unsettled row; every other waybill attested cancelled; refused when both parcels move.
- **K-5.** The evidence standard: `CARRIER_LOOKUP`, or an `OPERATOR_STATEMENT` that may create a shipment although RC-5 does not count it as verified (Q3). The report event gets a structured waybill and carrier field. The source row must be uncertain or found by a lookup.
- **K-6.** COD: snapshot plus acknowledgement; the N-2 exception; the ledger untouched.
- **K-7.** One adoption per order in v1.
- **K-8.** Secondary shipments: tracked as evidence and ignored by the active readers.

Also: migration 0055; TEST_STRATEGY rows `LWK-01 …`; Event Catalog entries; an addendum to `HOLD_DESIGN_12A.md`. **No new permission and no new role.**

## 8. Open questions (reply in one line, e.g. "Q1 B, Q2 a, Q3 a …")
| # | Question | Recommended |
|---|---|---|
| Q1 | Which option: **A** (correct R1 on the carrier row) or **B** (adoption record and adoption-origin shipment, carrier rows untouched)? | **B** |
| Q2 | Step-up: (a) reuse `shipment_hold_resolve`; (b) a fourth protected action `shipment_hold_keep_waybill` (amends A-6) | **(a)**: the challenge is already bound to the order and the role is dedicated |
| Q3 | Evidence for W1 when the carrier cannot be looked up: (a) an `OPERATOR_STATEMENT` is enough to create the shipment, graded, marked unverified and audited (an exception to RC-5's "verified"); (b) KEEP only with `CARRIER_LOOKUP` | **(a)**: no real carrier has a verified lookup today, so (b) would make KEEP unusable; the grade stays visible |
| Q4 | Cancellation of W2: (a) a person's attestation with evidence (as H-6 already accepts), never recorded as a carrier-confirmed cancellation; (b) wait for the carrier-confirmed cancellation flow (K.1, not built) | **(a)** |
| Q5 | Both parcels already moving: (a) KEEP refused, the hold stays OPEN for a person; (b) design "keep both" now | **(a)**: "both" (BK) is unresolved |
| Q6 | Live COD differs from the snapshot (S5): (a) KEEP needs an explicit acknowledgement, then the N-2 exception; (b) refuse KEEP | **(a)**: the parcel exists anyway |
| Q7 | KEEP while payment is `PAYMENT_REVIEW_REQUIRED` or the live COD cannot be computed: (a) allowed with acknowledgement, the COD check left to the sweep; (b) refused | **(a)** |
| Q8 | One adoption per order for ever in v1 (a later change of primary is a separate package)? | **Yes** |
| Q9 | Starting status of the kept shipment: (a) `CREATED`, then tracking catches up; (b) the status shown in the evidence | **(a)** |
| Q10 | The insert check for ordinary shipments that B found missing (`0029:80` is UPDATE only): (a) a separate small change; (b) inside the KEEP package | **(a)** |
| Q11 | Should an adoption whose R1 had a **carrier-verified** absence (E-1 … E-5) be reported as an incident against that adapter's E-4 declaration? | **Yes** |
| Q12 | Order of work: (a) this package after the founder accepts Phase 11; (b) now, before the acceptance | **(a)**: the R-13 switch is off and the two hold routes are not yet for real users (H-5). Migration 0055 would run on disposable databases only; persistent databases stay gated as for every migration after 0039 |

## 8a. Founder decision of 2026-12-21
The founder answered "Làm theo đề xuất đi" ("do it as recommended"). It was relayed by the coordinating session on 2026-12-21. Recorded answers:

| Q | Answer |
|---|---|
| Q1 | **B**: an adoption record and an adoption-origin shipment; carrier rows untouched |
| Q2 | (a) reuse the step-up `shipment_hold_resolve` |
| Q3 | (a) an `OPERATOR_STATEMENT` may create the shipment, graded, marked unverified and audited |
| Q4 | (a) the cancellation of the other waybill is a person's attestation with evidence, never a carrier-confirmed cancellation |
| Q5 | (a) both parcels moving: KEEP refused, the hold stays OPEN |
| Q6 | (a) a live COD different from the snapshot needs an explicit acknowledgement, then the N-2 exception |
| Q7 | (a) allowed under `PAYMENT_REVIEW_REQUIRED`, or when the live COD cannot be computed, with the acknowledgement; the COD check is left to the sweep |
| Q8 | Yes: one adoption per order in v1 |
| Q9 | (a) the kept shipment starts at `CREATED` |
| Q10 | (a) the insert check for ordinary shipments is a separate small change |
| Q11 | Yes: an adoption contradicting a carrier-verified absence is reported as an incident against the adapter's E-4 declaration |
| Q12 | (a) built after the founder accepts Phase 11 |

**Amendment text approved the same day** ("Duyệt K-1…K-8"). It is copied into ADR-016 §3.6 as the amendment of 2026-12-21. The planned tests are LWK-01 … LWK-19 (📝).

What this decision does **not** do:
- it approves no migration and no code;
- it does not switch R-13 on.

## 9. Limits of this document
- Nothing was run. The line references were read at `c02fe58`. The reader inventory comes from grep and may miss a reader (BL.3 point 3).
- Not checked: customer notifications for a secondary waybill; whether a real carrier's tracking returns the full history of an older waybill (S4); the order statuses (cancelled or refunded) at the time of KEEP.
- The designers' full texts (option, critique and answer for each) were working files and are not kept in the repository; this document carries their content.
