# Task Record: keeping a late waybill (ADR-016 amendment of 2026-12-21, K-1 … K-8), part (a)+(b)

Date: 2026-12-21. Branch: `claude/quirky-chatelet-3fb364`. Decision: option B of `docs/phase-11/LATE_WAYBILL_OPTIONS.md`, Q1–Q12 as recommended, the amendment text approved as "Duyệt K-1…K-8", Phase 11 accepted the same day (checklist item 5: the build starts once Phase 11 is accepted). The founder delegated technical decisions to the coordinating session. The R-13 switch stays off.

## What was built
- **Migration 0055** (`packages/db/migrations/0055_late_waybill_adoptions.sql`):
  - `late_waybill_adoptions`: append-only (UPDATE, DELETE, TRUNCATE refused), RLS, composite FKs, `SELECT, INSERT` for `lsc_app`, the simulation guard. UNIQUE per order (K-4.7), per source row, per RESOLVED event and per carrier waybill. CHECKs for K-5 and K-6 (the acknowledgement; the default COD equals the snapshot; a carrier COD only with a carrier lookup).
  - The insert guard re-checks K-1 … K-4 and the separation of duties of A-5 and H-3 for every carrier row of the order, acting user = resolver.
  - Deferred checks: an adoption commits only with its hold RESOLVED by the resolver in the same case and with its shipment; a RESOLVED event `KEEP_LATE_WAYBILL` commits only with its adoption.
  - `shipments`: `result_id` nullable, `origin`, `adoption_id`, exactly one origin; `shipments_guard` keeps the facts immutable with the two new columns (now with a pinned `search_path`); a new insert trigger checks adoption-origin shipments only (Q10).
  - K-2: `carrier_batch_results_hold_guard` widened (adoption ⇒ no new row, no restart into REQUESTING, message `K-2:`); a new trigger keeps an adopted waybill off every carrier row.
  - K-7 CHECK values: `NOT_PRIMARY` (remittance lines) and `SECONDARY_SHIPMENT_MOVED` (shipment exceptions). No reader uses them yet.
  - Unchanged (K-8): DB-4/DB-6 (`carrier_batch_results_guard`, SHD-08), the 0041 index, T-7, R-12, MR2.
- **K-2 in the code:** `SubmitApprovedItem` refuses `ORDER_ALREADY_SUBMITTED` (`detectedBy: ADOPTION`); the result import lists the line as `ALREADY_SUBMITTED`; the File B start lists the adoption among the live rows; the export snapshot's `orderCarrierLocked` counts the adoption for every version; `guardOneLive` maps the `K-2:` trigger refusal to `OrderAlreadySubmittedError`; `waybillInUse` also reads adoptions.
- **Use case and route:** `AdoptLateWaybill`, `POST /orders/:id/hold-resolution/keep-late-waybill`. Permission `shipments.reconciliation.resolve`, step-up `shipment_hold_resolve` bound to the order, the role rules of H-6, lock order of Round 27 (step-up, role lock shared, order `FOR UPDATE`, hold `FOR UPDATE`, carrier rows by id; shipments read only). Carrier lookup by the source row's client code before the transaction (K-5). Refusals: the role and SoD codes of the hold resolution, then `ADOPTION_EXISTS`, `SOURCE_NOT_ADOPTABLE`, `LATE_WAYBILL_MISMATCH`, `SOURCE_NEVER_SENT`, `WAYBILL_NOT_REPORTED`, `WAYBILL_IN_USE`, `OTHER_ROW_UNSETTLED`, `OTHER_WAYBILL_NOT_ATTESTED`, `SHIPMENT_PENDING`, `OTHER_PARCEL_MOVING`, `COD_CHANGED_SINCE_SUBMISSION`; each audited as `order.late_waybill_keep_refused`, the hold stays OPEN.
- **The report** of H-1 now stores `detail.reported = { carrierCode, waybill }` (K-4.3).
- **N-2:** the outbox topic `order.late_waybill_kept` runs `CheckPostSubmissionChange` for the order; the sweep after a policy activation (`ordersWithLiveRows`) includes adopted orders.
- **Q11:** a verified absence on the source row writes `carrier.absence_declaration_incident` (audit and outbox).
- **The C-2 rule** moved to `domain/late-waybill.ts` (`nothingAtCarrier`); `closeFailedRetry` uses it unchanged.
- **Contract:** `docs/api/openapi.json` and `apps/web/src/lib/api-types.ts` regenerated.
- **Docs:** EVENT_CATALOG, DATABASE_DESIGN (DB-19), ADR-016 "current effect" note, TEST_STRATEGY LWK rows annotated.

## Decisions taken in the build (technical, by delegation)
1. The resolver names the source row (`sourceResultId`). The source row must be FAILED_FINAL, without a waybill, of the carrier named, with an account.
2. Every R-12-marked FAILED_FINAL row has `absence_verified_at` (the R-12 backstop), so a keep based on an `OPERATOR_STATEMENT` is always a Q11 incident. Only a never-uncertain row kept on a carrier lookup is not.
3. "Picked up" (K-4.5) means any status other than CREATED, PICKUP_PENDING or CANCELLED.
4. A SUCCEEDED row of the order without a shipment refuses `SHIPMENT_PENDING` (option A's critique 7).
5. The database's K-4.1 backstop does not know an adapter's pre-send errors, so it is stricter than the code for the third branch of C-2. No adapter declares any today.
6. K-8 "gated like the two hold routes": the hold routes do not read the R-13 switch. They are gated by the dedicated role that nobody holds until a shop owner grants it (H-5). The new route does the same.
7. The adoption's source timestamps are copied from the source row by the insert guard, never compared with what the caller sent (a client reads timestamps to the millisecond, the database stores microseconds; found by the review). A refusal of a 0055 guard rule is answered with the matching 409/403 code (`detectedBy: DATABASE`), never a 500.
8. Accepted residual (review): K-2 blocks a new row, a restart and W1 on any carrier row; it does not block an UPDATE that writes another waybill on an existing settled row of an adopted order. No such path exists today (the other rows are settled before KEEP, the source row is FAILED_FINAL and terminal).

## Tests actually executed
- **In this worktree** (no disposable PostgreSQL):
  - `tsc` (app and tests): passed.
  - `eslint`: no findings.
  - `npm run arch`: no violations.
  - `openapi:check`: up to date.
  - No-database suite: 13 files, 215 tests passed.
- **In the main checkout**, run by the coordinating session on 2026-12-21 with disposable PostgreSQL 16.16:
  - Full suite at e9d889c: db 286/286; API 916 passed, 6 skipped. The only 2 failures were LWK-12 and LWK-14: their tests expected another SQLSTATE from the append-only trigger (42501), and LWK-12 never reached the K-6 CHECK. Fixed in fd23091.
  - At fd23091:
    - `late-waybill-keep.test.ts`: 18/18.
    - The 11 related files (function-privileges, temp-shadowing ×2, migration-0042, rls, order-hold ×3, one-live-submission, file-b-start, result-import): 178/178.
  - The full suite was not run again at fd23091; only the test file changed.
- **LWK rows ✅:** 01, 02, 04, 05, 06, 07, 08, 09, 10, 11, 12, 14, 18, 19. The limits of each are stated in TEST_STRATEGY §2.6.
- **LWK rows 📝 after part (a)+(b):** 15 partly shown; 03, 13, 16, 17 not written (all done in part (c), below).

## Not done (next steps)
- **K-7 readers (LWK-13):** follow-up, remittance (`NOT_PRIMARY`), COD outstanding, customer risk, privacy open orders, the dashboard's delivered COD, the post-submission check ignoring secondary shipments, the `SECONDARY_SHIPMENT_MOVED` exception.
- **LWK-03 and LWK-16** (forced interleavings) and **LWK-17** (negative controls).
- The rest of **LWK-15**, listed in TEST_STRATEGY.
- **Web:** the decision on the hold screen (W-series).

## Part (c), stacked on bd01b58 (branch `claude/late-waybill-k7`)
- **K-7 readers.** A shipment of an adopted order other than the kept one is *secondary*. The rule is one SQL condition in `shared/infrastructure/db/secondary-shipment.ts`, and `ShipmentRow.secondary` reads it. Readers:
  - follow-up candidates;
  - the remittance import: a line for a secondary waybill is `NOT_PRIMARY`, marked for review and never settled;
  - the COD outstanding list;
  - customer risk (`shipmentOutcome`);
  - privacy's open-order check;
  - the dashboard's delivered COD;
  - `CheckPostSubmissionChange`.
- **Follow-up already running (review).** A follow-up opened before the keep never acts on the parcel once it is secondary: `runOne` answers SKIPPED (no message, no staff task). It stays ACTIVE, because closing it needs a stop reason the `shipment_followups` CHECK does not have; such a row stays due and is skipped on every tick. A stop reason for it is a follow-up.
- **Web:** the shipments page labels `SECONDARY_SHIPMENT_MOVED`.
- **Secondary moves.** A secondary shipment is still polled. Each applied status move opens `SECONDARY_SHIPMENT_MOVED`, deduplicated per edge, and enqueues `shipment.exception_opened`.
- **Readers left unchanged on purpose:**
  - the dashboard's shipments by status;
  - the shipment list and shipment detail, which show every parcel as evidence;
  - polling.
- **Tests written:** LWK-03, LWK-13, LWK-16, LWK-17 and the rest of LWK-15, in `late-waybill-keep.test.ts`. Their limits are in TEST_STRATEGY §2.6.
- **Web:** K-1…K-8 do not ask for a screen; K-8 says the list of open holds needs its own plan. The KEEP decision on the hold screen is a follow-up with its own plan.
- **Executed in the worktree:** tsc (api and web), eslint, arch, openapi:check, and the no-DB suite (215/215).
- **Executed in the main checkout** (coordinating session, 2026-12-21, disposable PostgreSQL 16.16, at d396c6c):
  - `late-waybill-keep.test.ts`: 23/23.
  - Full suite, files in parallel: db 286/286; API 923 passed, 6 skipped, 0 failed (followup, remittance, risk, privacy, dashboard and shipments included).
  - LWK-17's DISABLE TRIGGER met no lock timeout and collided with no other file.
- **LWK rows after part (c):** LWK-01 … LWK-19 are all ✅, with the limits stated in TEST_STRATEGY §2.6.
