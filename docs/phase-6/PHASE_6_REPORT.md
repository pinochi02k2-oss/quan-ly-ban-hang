# Phase 6 Report — Core commerce

Date: 2026-11-27 · Branch `phase-6/core-commerce` (branched from `phase-5/foundation`; neither is merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).
Status: **accepted by the founder on 2026-11-27** (deviations 1–8 accepted; ORD-02 moves to the Phase 7 gate). Acceptance criteria: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 6.

## 1. Results per step
| Step | What was built | Result | Evidence (actually executed) |
|---|---|---|---|
| 6.1 Catalog | Products and variants: whole-đồng price, SKU unique per shop, If-Match/ETag | ✅ | PRD-01..07, CI #11 |
| 6.2 Customers | Customers, platform identities, addresses (2025 province/ward codes). Phone and address line are AES-GCM sealed, bound to tenant and field; HMAC phone lookup; detail reads audited | ✅ | CUS-01..10, CI #13 |
| 6.3 Channels | Social accounts (real platforms refused below SANDBOX_VERIFIED), credential vault (ciphertext hidden from the app role, every reveal logged), signed webhook intake (raw-body HMAC, ±5 min window, dedupe), consent records | ✅ | INT-01..05, CMT-01 (webhook), CMT-04, CON-01, CI #20 |
| 6.4 Live and comments | Livestreams and live codes; manual, CSV and simulated-webhook comments; rule parser RULES-1; one draft order per customer per live; FIFO stock by platform time; review queue | ✅ | PRS-01..07 (2 × 10k property runs), CMT-01/02/03/05/06, LIVE-01, REV-01, WHK-01, CI #22 |
| 6.5 Orders | Orders idempotent per (source, ref); server-side prices; frozen encrypted address; reservations that never oversell; waitlist; confirm/cancel | ✅ | ORD-01, ORD-03..07, STK-01..04, CI #15 |
| 6.6 Ledger | Append-only payment ledger (trigger-enforced), events, SoD in use case and database, provider ref once per shop, refunds/reversals capped, summary projection, cancel blocked while money is held | ✅ | PAY-01..10 (COD-01..08 through the API), CI #18 |
| 6.7 Calculator | `OrderFinancialCalculator` FIN-1 (pure). F-6 counterexample found by CI, then fixed | ✅ | COD-01..08, 13, 14; F-1..F-8 at 10,000 runs; CI #9 → #11 |
| 6.8 Reconciliation | GENERIC_CSV statements, proposals (LSC ref; amount ± 2 days), confirmation by another person (VERIFIED + MATCHED), VietQR EMVCo + CRC-16 | ✅ · VietQR **not verified in banking apps** | QR-01..04, REC-00..06, CI #24 |
| 6.9 Policies | Versioned, strict, shop-owner-approved policies: shipping_fee, payment_rules, reconciliation (auto-match / owner-approved auto-verify) | ✅ | POL-01..07 (COD-13/14 with tenant policy), CI #26 |
| Gate | Mutation testing + end-to-end demo | ✅ | CI #28: 94.78 %, DEMO-06 |

## 2. Acceptance criteria (IMPLEMENTATION_PLAN §Phase 6)
| Criterion | Result |
|---|---|
| COD-01..08 and COD-13/14 pass | ✅ Calculator level (financial.test) **and** through the API: PAY-01..07 cover COD-01..08; POL-04 covers COD-13/14 with a real tenant policy |
| F-1..F-8 property tests pass at ≥ 10k runs | ✅ every verify run since CI #11 (10,000 runs each) |
| Mutation score ≥ 90 % on financial | ✅ **94.78 %** (418 of 441 mutants killed; Stryker 10.1.1 on `order-financial-calculator.ts`, CI #28, [run 45992988988](https://github.com/pinochi02k2-oss/quan-ly-ban-hang/actions/runs/45992988988)).
  - **First measurement was 66.89 %** (CI #27). The property tests proved the invariants but pinned few exact outputs. `financial-spec.test.ts` (SPEC-01..51) closed the gap.
  - **23 mutants survive:**
    - 19 are tie-break comparators in sorts, where ids are unique, so they are equivalent or nearly so;
    - 1 is the D-2 loop bound (`<=` reads past the end harmlessly);
    - 3 are `type === 'PAYMENT'` filters that only matter for a non-payment row with purpose DEPOSIT, which the API never creates.
  - The gate is now enforced on every push (`thresholds.break = 90`) |
| CMT-01..05 pass | ✅ CMT-01 (6.3 + 6.4), CMT-02, CMT-03, CMT-04, CMT-05 |
| ORD-01..02 pass | ORD-01 ✅. **ORD-02 (an order edit invalidates the affected export version) cannot pass yet**, because export versions are Phase 7. The hook is in place: every order change emits `order.changed` in the same transaction. Proposed: move ORD-02 to the Phase 7 gate |
| Cross-tenant suite covers every new route automatically | ✅ Every new tenant route declares its scope. The world seeds a tenant-B row for each of 13 new entity kinds; the suite requires 404 for B's ids and checks that collections never show B's data |
| **Gate:** demo of comment → order → payment → COD breakdown | ✅ `DEMO-06` (`apps/api/test/demo-phase6.test.ts`) runs in every CI build, through the public API only. Steps:
  1. A live with code A12; the comment "chốt A12 đỏ size M x2" becomes a draft order with stock reserved.
  2. An address and a 30,000đ shipping fee are added.
  3. VietQR is generated for a 200,000đ deposit (`LSC <ref>`).
  4. The statement line is imported as a proposal. COD stays 500,000đ until confirmed. The importer cannot confirm (403); the owner confirms.
  5. The breakdown: merchandise 500,000 − verified paid 200,000 = outstanding 300,000; shipping to collect 0 (default policy); **final COD 300,000đ**, PARTIALLY_PAID, FIN-1. Passed in CI #28 |

## 3. CI run history (Phase 6)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #9 | `7bd7d30` | ❌ 127/128 | First Phase 6 run (6.7 calculator). **F-6 found a real bug:** a refund larger than payments switched off UNPAID_ONLY shipping, so COD went *down* |
| #10 | `edd89b1` | ❌ 135/136 | F-6 fixed. PRD-04: a missing If-Match returned 412 instead of 428 (real API bug) |
| #11 | `ea3f364` | ✅ | 6.1 + 6.7 green |
| #12 | `665c7d9` | ❌ no jobs ran | Workflow file invalid: my edit broke `ci.yml` (a literal `\n` became a newline) |
| #13 | `513fe65` | ✅ 146 + 2, E2E | 6.2 |
| #15 | `62bd091` | ✅ 156 + 2, E2E | 6.5 |
| #17 | `05f0f08` | ❌ 165/166 | PAY-09 test bug: the replayed request had a different body |
| #18 | `81e1f1c` | ✅ 166 + 2, E2E | 6.6 |
| #20 | `38ca38f` | ✅ 174 + 2, E2E | 6.3 |
| #22 | `4287f00` | ✅ 201 + 2, E2E | 6.4 |
| #24 | `359d51c` | ✅ 212 + 2, E2E | 6.8 |
| #26 | `9cf9839` | ✅ 219 + 2, E2E | 6.9 |
| #27 | `2b6be24` | ❌ verify ✅ 219 + 2, E2E ✅, **mutation 66.89 %** | First real mutation measurement, below the gate |
| #28 | `d48a7c5` | ✅ **246 + 2, E2E, mutation 94.78 %** | SPEC-01..51 and DEMO-06 added. [run 45992988988](https://github.com/pinochi02k2-oss/quan-ly-ban-hang/actions/runs/45992988988) |

Status-only commits (#14, #16, #19, #21, #23, #25) re-ran green and are omitted.

## 4. Migrations added in Phase 6
`0012_catalog` · `0013_customers` · `0014_orders` · `0015_payments` · `0016_channels` · `0017_live` · `0018_reconciliation` · `0019_policies`.
All 19 migrations apply to a fresh database (`npm run db:verify-migrations`, run locally before every push).
- Every new tenant table has `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, an RLS policy and the narrowest grants.
- No new table has a DELETE grant.
- Append-only tables (ledger events, comment edits, consent, credential access log) have no UPDATE grant at all.

## 5. Incidents and lessons (transparent record)
1. **The property test found a real COD bug (CI #9).** A counted refund larger than the payments made the net negative. The "unpaid" check (`net = 0`) then failed, so shipping stopped being collected and COD fell. Fix: a negative net counts as nothing paid, and the order is still flagged `PAYMENT_REVIEW_REQUIRED`. The rule clarification is in FINANCIAL_AND_COD_RULES §9; a regression test uses the counterexample.
2. **API bug: a missing If-Match returned 412** instead of 428 (CI #10). A dedicated `PRECONDITION_REQUIRED` error kind was added.
3. **I broke the CI file** (CI #12) by writing a regex escape through a shell heredoc. Since then, CI edits go through the Edit tool and are YAML-validated locally before pushing.
4. **Test bug in PAY-09** (CI #17): the test regenerated `occurredAt`, so the "replay" had a different body. The code was right (a different body is not a replay).
5. **The mutation gate was not met at first (66.89 %).** I report it rather than lower the threshold. Example-based specification tests now pin every output field, and the score is 94.78 %.
6. **Bugs caught locally before CI**, by running the compiled pure code, since vitest cannot run on this machine:
   - a statement date without a time (`01/12/2026`) produced an invalid timestamp;
   - the parser and VietQR were also checked with 10k-run property checks.
7. **Lost browser sign-in:** the in-app browser lost its GitHub sign-in once. The founder signed in again; no credentials were handled by me.

## 6. Deviations from the plan (for acceptance)
1. **`refunds` table folded into the ledger.** A refund or reversal is a ledger row with `original_transaction_id`. The cap (Σ undo ≤ payment) is enforced by a trigger and by the use case.
2. **Transfers (L-6) deferred** to order merge/split (Phase 7 consolidation). The columns and CHECKs are already in place.
3. **`webhook_events` stores only verified, routed events** (tenant_id NOT NULL). Unknown accounts and bad signatures are logged and rate-limited, but not stored (flood protection).
4. **Live codes point at a product**, not a variant; the parser chooses the variant from size/colour words.
5. **The review queue was moved forward** from Phase 9: the parser needs it.
6. **Consent records were built in 6.3** instead of 6.2, together with the channels that must check them.
7. **ORD-02 moves to Phase 7** (it needs export versions).
8. **The mutation job uses 300 property runs per property** instead of 10,000. It re-runs the suite per mutant. The 10k gate stays in the verify job.

## 7. Known limitations and risks carried forward
- **Late-arriving comments:** a comment that *arrives* after later-timestamped comments were already processed cannot take their reserved stock back. Reallocation is part of Phase 7 consolidation.
- **Concurrent edits:** staff setting `sellableQty` while orders reserve stock is last-write-wins on the absolute value.
- **Integrations not yet verified:**
  - VietQR has not been verified in real banking apps (readiness DOCUMENTED).
  - Statements support only GENERIC_CSV; per-bank formats need sample files.
  - No real Facebook/TikTok connection exists, as intended.
- **Encryption keys:** PII and credential keys are static environment keys (`PII_ENCRYPTION_KEY`, `PII_HMAC_KEY`, `CREDENTIAL_ENCRYPTION_KEY`). KMS envelope encryption and key rotation are a later hardening step.
- **Projection refresh is asynchronous:** after a policy change, open orders' stored summaries are refreshed by an outbox consumer, while live reads always use the current policy.
- **Order reference collisions:** the order reference is 10 hex digits of the order id. A collision is reported as MISMATCH, never guessed.
- **Erasure requests (PDPL):** these need an audited platform procedure; customers are currently archived, never deleted.

## 8. Decisions requested
1. **Accept Phase 6**, with deviations 1–8 above, ORD-02 moved to the Phase 7 gate, and the mutation-score result in §2.
2. **Merge** `phase-5/foundation` and `phase-6/core-commerce` into `main` via a GitHub pull request (the `gh` CLI is not installed here, so this is done from the GitHub website).
3. **Inputs needed for Phase 7–8:**
   - 2–3 real bank-statement exports (any bank) to add per-bank parsers;
   - the first carrier (GHN or GHTK) and their File B template;
   - checking a VietQR code in three banking apps (I can generate test payloads).
