# Phase 8 Report — Shipping

Date: 2026-11-28 · Branch `phase-8/shipping` (branched from `phase-7/export-approval`; none of phases 5–8 is merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).
Status: **accepted by the founder on 2026-11-28, with the carrier simulator only** (deviations 1–10 accepted; 8.7 — a real adapter and its sandbox contract test — stays open until a sandbox account is provided). No sandbox account was provided, so step 8.7 (a real GHN or GHTK adapter and its sandbox contract test) was not built, as the plan foresaw. Acceptance criteria: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 8.

## 1. Results per step
| Step | What was built | Result | Evidence (actually executed) |
|---|---|---|---|
| 8.1 Accounts, port, simulator | Per-shop shipping accounts (pickup contact sealed); a real carrier account is refused until SANDBOX_VERIFIED. `CarrierAdapter` port. The simulator behaves like a carrier without an idempotency key: a duplicate client code is rejected, lookup works by our code, and scripted faults are consumed in order. It is never bound in production | ✅ | SIM-04, CAR-01..03, CI #55 |
| 8.2 Submit one approved item | `carrier_batch_results` is written before the call (lease, idempotency key = export item). **Four layers:** (1) approval checks, (2) live recompute of the order, (3) the DB-4/DB-6 trigger plus the DB-5 unique index, (4) a lint rule: only `submit-approved-item.ts` may call `createOrder`. UNKNOWN is resolved by lookup, never resent | ✅ | APR-01/02/03/05, COD-11/12, DB-4/5/6, SHP-01..04, CI #57 |
| 8.3 Dispatch + retry failed only | Dispatch of a version: one queued job per approved item; unsettled outcomes are retried by the outbox, up to 5 tries per item. The round ends SUBMITTED or PARTIALLY_SUBMITTED. "Retry failed only" resubmits only retryable or unresolved items, with the same account. Web: dispatch panel, waybill column | ✅ | FR-SHP-2, APR-06, **E2E-06 (gate)**, CI #59 |
| 8.4 Tracking | Shipments; an 11-state machine enforced in code and in the database; events deduplicated and applied in time order; late events kept as history; impossible jumps and unknown statuses become exceptions; post-submission money changes open `POST_SUBMISSION_FINANCIAL_CHANGE`. Web: `/app/shipments` | ✅ · polling only (no webhooks) | TRK-01..03, CI #61 |
| 8.5 Manual tracking import | Portal result file → only approved, not yet submitted items match (source MANUAL_IMPORT, still trigger-checked); every other row is listed for review; the file is stored with its SHA-256 and imported once | ✅ | EXP-12, CI #64 |
| 8.6 COD remittance | Carrier statement → MATCHED / SHORT / OVER per delivered shipment; fees kept apart; differences become exceptions; MISSING lists unpaid deliveries; a shipment is settled once (DB) | ✅ · order ledger not touched | REM-01..04, CI #66 |
| 8.7 Real adapter (sandbox) | — | ⛔ **not built** (no sandbox account) | — |
| Gate | Approved batch → waybills; no duplicates under fault injection | ✅ **with the simulator** | E2E-06 |

## 2. Acceptance criteria (IMPLEMENTATION_PLAN §Phase 8, plus items moved from Phase 7)
| Criterion | Result |
|---|---|
| APR-05 (a retry of a successful submission creates no new waybill) | ✅ The rerun answers from the record with zero calls (spy counters); DB-5 makes a second success impossible |
| APR-06 (partial failure → only failed items retried) | ✅ A retryable failure ends the round PARTIALLY_SUBMITTED; retry-failed submits only that item; succeeded and finally rejected items are never sent again |
| SHP-01..04 | ✅ SHP-01: a lost answer is looked up, never resent (created → found; not created → absent → one retry; lookup outage → still unknown). SHP-02: 5xx retried, rejections final. SHP-03: a garbled answer is resolved by lookup. SHP-04: a COD mismatch is flagged, alerted, and opens an exception on the shipment |
| TRK-01..03 | ✅ Valid transitions; invalid ones go to review without corrupting the shipment (the database refuses them too); out-of-order events never move the status back |
| From Phase 7: EXP-12, APR-01, the "0 carrier calls" halves of APR-02/03 and COD-11/12 | ✅ All asserted with zero calls on the simulator's call counters; forged inserts are refused by the DB-4/DB-6 trigger |
| **Sandbox contract test recorded with its CI run ID** | ⛔ **Not met: no sandbox account.** GHN and GHTK stay at readiness DOCUMENTED; no real adapter is bound |
| **Gate:** approved batch → sandbox waybills; no duplicates under fault injection | ✅ **With the simulator, not a sandbox.** E2E-06 runs the real API, worker and PostgreSQL. It injects a 5xx and a lost answer after creation, then dispatches through the browser. Result: every approved order gets exactly one waybill, the simulator holds exactly one order per approved item, and every fault was consumed (CI #59 onward) |

## 3. CI run history (Phase 8)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #55 | `ea80d66` | ✅ 302 + 5, 5 E2E, mutation 95.01 % | 8.1 |
| #57 | `d0c5c38` | ✅ 308 + 5, 5 E2E, mutation 94.78 % | 8.2 |
| #59 | `4e40989` | ✅ 312 + 5, **6 E2E incl. E2E-06**, mutation 95.01 % | 8.3 (E2E-06 confirmed in the job log, 45.7 s) |
| #61 | `06ff775` | ✅ 321 + 5, 6 E2E, mutation 94.78 % | 8.4 |
| #63 | `606d5ca` | ❌ 324/325 | 8.5. Re-importing the same file into an already SUBMITTED version answered VERSION_NOT_IMPORTABLE before FILE_ALREADY_IMPORTED |
| #64 | `fc10be5` | ✅ 325 + 5, 6 E2E, mutation 94.78 % | The duplicate-file check now comes first (the more precise answer) |
| #66 | `a8013b7` | ✅ **329 + 5, 6 E2E, mutation 95.01 %** | 8.6 |

Status-only commits (#56, #58, #60, #62, #65, #67) were green. #54 recorded the Phase 7 acceptance.

## 4. Migrations added in Phase 8
`0026_shipping_accounts` · `0027_carrier_results` · `0028_dispatches` · `0029_shipments` · `0030_carrier_result_imports` · `0031_cod_remittances`.
All 31 migrations apply to a fresh database (`npm run db:verify-migrations`, run locally before each push).
- **Tenant tables:** every new one has RLS and composite FKs. The cross-tenant world seeds tenant-B rows for the new resource kinds (shipping_account, shipment, shipment_exception, cod_remittance), the shipped chain through the guarded path.
- **Append-only tables:** submission imports, remittances, shipment events.
- **Update grants:** only lifecycle columns can be updated.
- **Simulation guards:** the simulator tables and every table with `is_simulated` refuse simulated rows in production.
- **Triggers:**
  - DB-4/DB-6 on `carrier_batch_results` (insert and every restart);
  - the shipment state machine (`shipment_transition_allowed`);
  - the version guard now allows PARTIALLY_SUBMITTED → SUBMITTING for a retry.

## 5. Incidents and lessons (transparent record)
1. **CI #63:** a check order made a precise answer (`FILE_ALREADY_IMPORTED`) lose to a generic one. The test was right; the code was changed.
2. **Caught before committing**, by reviewing my own code against the spec:
   - **A lookup needed even after invalidation.** A lost answer must be resolved even if the approval was invalidated since, because the order may already exist at the carrier. I moved the reconciliation lookup ahead of the layer-1 refusal. Nothing new is ever created without layers 1–3.
   - **A test shortcut that could cause flakiness.** I first built tenant B's shipped chain by disabling triggers. Test files run in parallel, and one of them asserts those triggers, so that could have produced false passes. The chain is now built through the guarded path.
   - **A placeholder left in a use case.** I wrote a nonsense placeholder for the simulated flag in `CreateShipment`. It was replaced before any commit by the flag on the submission record.
   - **A rule that guessed.** A remittance fee above the collected COD was first clamped to the COD. That was a guess, so it is now an invalid row.
3. **Lint rule proven:** the layer-4 lint rule was proven to fire on a probe file (since removed) before relying on it.
4. **Lost browser sign-in:** the in-app browser lost its GitHub sign-in once. The founder signed in again; I handled no credentials.

## 6. Deviations from the plan (for acceptance)
1. **Simulator only; 8.7 not built.** No GHN/GHTK adapter, no sandbox contract test, readiness stays DOCUMENTED. A real account is refused (`INTEGRATION_NOT_VERIFIED`).
2. **No carrier webhooks:** tracking is polling only (on demand, plus the `tracking.poll` job). The 30-minute schedule is a deployment setting not wired yet. No carrier webhook format is claimed before 8.7.
3. **Carrier jobs use the default `events` queue.** The per-carrier concurrency limit (default 3) is configuration, not done.
4. **Status mappings:** only the simulator's `SIM` profile is seeded.
5. **Shipments from a portal import have no tracking feed** (no account here).
6. **The COD remittance does not change the order ledger.** Only GENERIC_CSV statements exist (no per-carrier formats).
7. **An order changed while its version is SUBMITTING** is refused before the call (`STALE_ITEM`) and stays unsubmitted; it goes into the next batch. A new version is not generated for a version that has started shipping, so its other orders are not shipped twice.
8. **Not built:** carrier quote, cancel and label.
9. **Retries:** our own counter (5 tries per item), on top of the outbox's linear backoff (15 s × attempt).
10. **Concurrency:** races are guarded by locks, leases and unique indexes (one open dispatch per version, one success per item). They are tested sequentially, not with true parallel workers.

## 7. Known limitations and risks carried forward
- **Integration not proven:** nothing is proven against a real carrier; the simulator encodes our reading of the public docs. GHN's own district and ward IDs will need the carrier area mapping table (empty).
- **Carried from Phase 7:** files are stored in PostgreSQL (no object store or presigned URLs yet); the administrative dataset is NOT_VERIFIED; notifications are in-app only.
- **New exceptions need people:** COD mismatches, post-submission money changes and remittance differences. There is a list and a resolve action, but no notification for them yet.

## 8. Decisions requested
1. **Accept Phase 8 with the simulator only**, with deviations 1–10 and 8.7 left open until a sandbox account exists. Alternatively, keep the phase open until a sandbox is provided.
2. **Merge** `phase-5/foundation`, `phase-6/core-commerce`, `phase-7/export-approval` and `phase-8/shipping` into `main` via a GitHub pull request.
3. **Inputs to close 8.7:**
   - the first carrier (GHN or GHTK) and a **sandbox account** (the token is entered by you in the app; I never handle it);
   - its File B sample, a portal result file and a COD remittance statement;
   - the administrative dataset checked against Decision 19/2025.
