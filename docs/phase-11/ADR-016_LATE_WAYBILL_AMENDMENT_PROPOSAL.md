# ADR-016 amendment proposal: keeping a late waybill (K-1 … K-8)

Status: **Accepted 2026-12-21 by the founder ("Duyệt K-1…K-8"), copied into ADR-016 §3.6 as "Amendment of 2026-12-21: keeping a late waybill".** ADR-016 is the authoritative text from now on; this file is kept as the record of the proposal. The planned tests are LWK-01 … LWK-19 in TEST_STRATEGY §2.6 (📝). *Text as proposed:* on approval the section below is copied into ADR-016 §3.6, after the amendment of 2026-12-17, and nothing else in ADR-016 is edited. Like the earlier amendments, it overrides the clauses it names (H-6, §3.3 point 1) by its "this section prevails" rule; their text stays as it is. No code, migration or test exists for it. Building waits for the acceptance of Phase 11 (decision Q12).
Date: 2026-12-21.
Source:
- the founder decision of 2026-12-21 on `LATE_WAYBILL_OPTIONS.md` ("Làm theo đề xuất đi": option B, Q1–Q12 as recommended; §8a of that document);
- `FOUNDER_DECISIONS_NON_CODE.md` D5.

Naming: K-1 … K-8 are the items of this amendment. They are unrelated to section K ("Q5: the permission to record an external cancellation") of `ADR-016_T6_TF1_OPTIONS.md`, which is cited below as "§K.1 of the options document". All names of tables, columns, routes, audit actions, outbox topics, error codes and test IDs are proposals until the build plan fixes them.

---

## Text proposed for ADR-016 §3.6

#### Amendment of 2026-12-21: keeping a late waybill (Founder Decision, option B of `docs/phase-11/LATE_WAYBILL_OPTIONS.md`)
The founder chose option B on 2026-12-21 and answered Q1–Q12 as recommended. Where this section and an earlier clause differ, **this section prevails**. It completes the hold resolution of H-6 with a third decision.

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
  - An adopted waybill can never be used by a carrier row or another shipment. The 0041 index and DB-4/DB-6 are unchanged.
- **K-3. Who and how.**
  - The permission `shipments.reconciliation.resolve` (role `carrier_reconciliation_resolver`) and the protected action `shipment_hold_resolve`, bound to the order, are reused: there are still three protected actions (A-6).
  - The role rules of H-6 apply (O-17, O-21, A-3; never an operator).
  - So does the separation of duties of A-5 and H-3, for every carrier row of the order, with `NO_ELIGIBLE_RESOLVER` when nobody else could act. In that case the hold stays OPEN (O-25).
  - The database checks the separation of duties again on the adoption insert.
  - Lock order of Round 27: step-up, role lock shared, order `FOR UPDATE`, hold, carrier rows by id, audit last. Shipments are read, not locked.
- **K-4. When KEEP is allowed.** All of the following must hold; otherwise KEEP is refused with a code and the hold stays OPEN:
  1. **No other row of the order is unsettled.** No row may be REQUESTING, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION or MANUAL_SUBMITTING. A FAILED_RETRYABLE row blocks KEEP unless it is one that the rule of C-2 would close, because nothing can exist at the carrier for it: it was never marked uncertain, or its absence was verified and no possibly accepted send came after. Unsettled rows are settled first by a lookup or by `ResolveCarrierOutcome`, both allowed under a hold (H-4).
  2. **The source row may really have reached the carrier.** Its `uncertain_at` is set (R-12), or a carrier lookup by its client code finds W1. A row whose only failures were validation or adapter-declared pre-send errors is never adopted.
  3. **W1 was reported in the current case.** The report of H-1 gains a structured waybill and carrier field for this.
  4. **Every other waybill of the order is attested cancelled at the carrier, with evidence.** This is a person's attestation, as H-6 already accepts for `EXTRA_WAYBILL_CANCELLED`. It is **not** a carrier-confirmed cancellation: §K.1 of the options document ("no success may be recorded without the carrier's confirmation") and DS-4 are unchanged, and no `shipping.external_cancellation_*` event is emitted.
  5. **Both parcels moving:** if the other parcel has been picked up, KEEP is refused and the hold stays OPEN for a person. "Keep both" is not decided.
  6. **W1 is not used anywhere yet:** it is on no carrier row and no shipment (`WAYBILL_IN_USE`).
  7. **One adoption per order** in this version. A later change of the primary waybill (PR-1, "a change of the selection is a new audited decision") is a future package, not a correction of this one.
- **K-5. Evidence.**
  - Before the decision, LSC looks W1 up by the source row's client code when the adapter can. FOUND with the same waybill grades the evidence `CARRIER_LOOKUP`. FOUND with another waybill refuses KEEP.
  - Otherwise the grade is `OPERATOR_STATEMENT`. **By this amendment an `OPERATOR_STATEMENT` may create the adopted shipment**, although RC-5 of the options document counts only the carrier grades as "verified". The grade is stored on the adoption, shown and audited, and the evidence is marked unverified.
  - The evidence file follows H-6: PNG, JPEG or PDF, 2 MB, hashed.
  - **Incident (Q11):** an adoption whose source row had a carrier-verified absence (E-1 … E-5) is recorded as an incident against that adapter's E-4 declaration.
- **K-6. Money.**
  - The adopted shipment's COD is what the carrier accepted. It is entered as a decimal string and never computed: from the lookup, or from the person's evidence, marked unverified; failing both, it is the source row's `cod_sent`, marked unverified. A difference from `cod_sent` gives `CARRIER_COD_MISMATCH`.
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

---

## Notes for the reviewer (not part of the ADR text)

### Clauses this amendment changes, and how
| Clause | Today | After |
|---|---|---|
| H-6, last sentences | keeping the late waybill "needs a carrier row to be created or changed and is a separate package" | it needs no carrier row (K-1) |
| `FOUNDER_DECISIONS_NON_CODE.md` D5 | "needs a carrier row to be created or changed" | already updated on 2026-12-21 to point here |
| §3.3 point 1, "carrier-locked" | a live carrier row | a live carrier row or an adoption (K-2) |
| `0029_shipments.sql:2` comment, "A shipment exists for every SUCCEEDED carrier submission", and `result_id NOT NULL` | every SUCCEEDED submission has a shipment, and every shipment has a carrier result | the comment stays true; a shipment may also come from an adoption, without a carrier result (K-1) |
| Options document BL.1 / PR-1 | one active primary per hold; a change of selection is an audited decision | one adoption per order in this version; changing it is a future package (K-4.7) |
| Options document PR-3 / PR-4 / PR-5 | ledger unchanged; readers use the primary; COD = snapshot of the selected submission | PR-3 kept (K-6). PR-4 through the secondary rule (K-7). PR-5 refined: the snapshot is recorded on the adoption, the shipment carries the COD the carrier accepted, and a difference opens `CARRIER_COD_MISMATCH` (K-6) |
| Options document PR-6 | `submission_attempt_id` undefined | row, attempt count and `last_sent_at` of the source row (K-1). This identifies the latest send known at decision time, not a proven attempt |
| Options document RC-5 | only the carrier grades are "verified" | an `OPERATOR_STATEMENT` may create the adopted shipment, graded and marked (K-5) |

### Clauses checked and left unchanged
- T-7 (FAILED_FINAL terminal) and R-12;
- DB-4/DB-6 (`0040_function_relation_qualification.sql:48-87`), so SHD-08 is not touched;
- the 0041 index;
- T-9, U-1 … U-4;
- §K.1 of the options document and DS-4;
- A-2 (exclusive permissions) and A-6 (three protected actions);
- O-25;
- the founder's COD rules.

### Work the build plan must carry (after Phase 11 acceptance)
- **One migration** (0055 at the time of writing; the next free number when it is built). The decision value `KEEP_LATE_WAYBILL` lives in the event's `detail` and needs no CHECK change. The migration carries: the adoption table with RLS, composite FKs and append-only triggers; the shipments `origin` and `adoption_id`; the widened hold guard; the adoption insert guard with the separation-of-duties backstop; a deferred trigger tying a KEEP event to its adoption; the waybill reuse guard; and two CHECK values (`NOT_PRIMARY` for remittance lines, `SECONDARY_SHIPMENT_MOVED` for shipment exceptions).
- **The structured waybill field** on the late-success report (K-4.3).
- **The reader inventory and its tests:** designer B found 23 readers of `shipments` by grep; the list must be redone and checked.
- **Event Catalog entries;** TEST_STRATEGY rows `LWK-xx`; `openapi.json` and `apps/web/src/lib/api-types.ts` regenerated.
- **Estimated size:** 9–12 working days (`LATE_WAYBILL_OPTIONS.md` §4).
