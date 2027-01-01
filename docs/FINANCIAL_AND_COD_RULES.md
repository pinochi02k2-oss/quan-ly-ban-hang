# Financial and COD Rules

> **Authoritative document.** This is the single specification of how money is recorded and how COD (cash on delivery) is calculated. Code: `packages/domain/financial` (`OrderFinancialCalculator`). Any change needs a new **calculation version** (§9) and founder approval.
> Directive: §8 (all), §13 (AI limits), §17 (mandatory tests).

## 1. Principles
1. **One authority:** only `OrderFinancialCalculator` computes merchandise totals, paid amounts, outstanding balance, COD, overpayment and payment status. The frontend, Excel exporter, AI layer and carrier adapters **read** its output, frozen into export snapshots. They never compute money themselves.
2. **Exact arithmetic:** whole-đồng `numeric(19,0)` in the DB and the bigint `Money` value object in code (ADR-003). No floating point anywhere money is handled.
3. **Append-only ledger:** history is never overwritten. Corrections are new events.
4. **Verified and reconciled only:** unverified, unreconciled, conflicting or AI-suggested amounts never reduce what the customer owes.
5. **Deterministic and explainable:** the same inputs always give the same output, together with reason codes and a breakdown.

## 2. Glossary
| Term | Definition |
|---|---|
| Merchandise total | Σ(quantity × unit price − line discount) − order discount. Never negative; a discount larger than the subtotal is rejected at input. |
| Payment transaction | One money movement reported by a provider, a bank statement, or staff. One row in `payment_transactions`. |
| Counted transaction | `status = VERIFIED` **and** `reconciliation_status ∈ {MATCHED, MANUALLY_CONFIRMED}`. Only counted transactions affect amounts. |
| Net verified paid | Counted PAYMENT − counted (REFUND + REVERSAL + CHARGEBACK) ± counted TRANSFER_IN/OUT. |
| Outstanding merchandise | max(0, merchandise total − net verified paid). |
| Overpayment | max(0, net verified paid − merchandise total). |
| Final COD | The amount the carrier collects from the recipient. Defined in §5. |

## 3. Ledger model (`payment_transactions`, append-only)
Required fields (directive §8.2):
- `tenant_id`, `order_id`, `customer_id`, `id` (transaction ID)
- `provider`, `provider_transaction_ref`, `provider_response_ref`
- `amount numeric(19,0) > 0`, `currency`
- `method`: BANK_TRANSFER · EWALLET · CASH · PLATFORM · CARRIER_COD_REMITTANCE · OTHER
- `type`: PAYMENT · REFUND · REVERSAL · CHARGEBACK · TRANSFER_IN · TRANSFER_OUT
- `purpose`: DEPOSIT · BALANCE · FULL · OTHER
- `status`: PENDING · VERIFIED · FAILED · REJECTED · DISPUTED
- `reconciliation_status`: UNRECONCILED · MATCHED · MISMATCH · MANUALLY_CONFIRMED
- `verified_at`, `verified_by`, `recorded_by`, `evidence_file_id`
- `idempotency_key`, `created_at`, `updated_at`

**Rules**
- **L-1:** the row itself is immutable. Status and reconciliation changes are appended to `payment_transaction_events` (from, to, actor, reason, evidence, at). The current values on the row are a projection maintained in the same transaction by the only use case allowed to change them.
- **L-2:** `UNIQUE (tenant_id, provider, provider_transaction_ref)` where the ref is not null. A second report of the same provider transaction is rejected with `DUPLICATE_PROVIDER_REF`, and it is never counted twice.
- **L-3:** every recording API call needs an `Idempotency-Key`. A replay returns the original result.
- **L-4 (separation of duties):** `verified_by ≠ recorded_by`. MANUALLY_CONFIRMED requires the `payments.verify` permission plus an evidence reference. The recorder of a transaction cannot reject it either (ADR-016 D3, Phase 12 step 11.C): `POST /payments/:id/reject` refuses the recorder, and `POST /reconciliation/items/:id/reject` refuses the user whose statement import recorded the proposal's payment, both with `403 SEPARATION_OF_DUTIES`. This covers refunds and reversals, which have their own recorder. A shop with a single holder of `payments.verify` therefore cannot reject a payment that person recorded; it stays PENDING (and blocks submission) until another holder rejects it, as for verification. Rejecting a payment needs `payments.verify` on both routes (since 2026-12-22, REC-09): the item route asks for it only when the rejection also rejects the PENDING payment the import created; an item whose payment stays as it is needs `reconciliation.manage` only. A caller without `payments.verify` gets `403 FORBIDDEN` for such a payment, the importer included.
- **L-5 (AI):** AI output, customer chat messages and uploaded screenshots may **attach evidence** or **propose** a match. They can never set VERIFIED, MATCHED or MANUALLY_CONFIRMED.
- **L-6 (merging and splitting orders):** money moves between orders only as a TRANSFER_OUT on the source plus a TRANSFER_IN on the target, created in one transaction with a shared `transfer_group_id`. Changing a transaction's `order_id` is never allowed.
- **L-7 (refunds):** a refund is a new REFUND row, linked to its original payment (`refunds.original_transaction_id`), with its own lifecycle. A refund can never exceed that payment's counted amount minus earlier refunds.
- **L-8 (no refund before the parcel is out of the way; step E2 of 11.E, ADR-016 §3.3, U-1, U-4, U-5, 11.E-B3, B15 and B16):** while a request to cancel an order that a carrier has is open, a refund or a reversal of that order is neither recorded nor verified, whatever its reason: `409 REFUND_BLOCKED_BY_CANCELLATION`. Otherwise the buyer could have the money and the goods.
  - It begins with the request, also before anybody has decided about it. It ends when the parcel that counts is `CANCELLED` or came back, or when the request fails, is turned down or taken back.
  - It lasts longer than that parcel while the order has an open hold, or while another parcel of it is moving (11.E-B16, since 2026-12-29). Moving means: picked up and not returned, so a parcel that reached the buyer counts as well. There can be a second parcel only after a late waybill. So the money of an approved cancellation can go back exactly when its `waitsFor` says `REFUND`.
  - After a sending that failed for certain there is no parcel. The rule ends with the approval then, unless a hold is open.
  - It belongs to the open request, not to the order. Whoever may change orders can end an approved request as failed: with `NOT_CARRIED_OUT`, or with `MONEY_KEPT` once the parcel has ended. From then on only the usual rules of a refund apply (L-4, L-7), even while the hold is still open. Without this way out, a second parcel that reached the buyer would block every refund of the order for good.
  - Rejecting a refund stays possible. A refund that was recorded before the request can be verified again when the rule has ended.
  - Recording, verifying and asking all lock the order first, so none of them can pass the other.

**Implementation notes (6.6, 2026-11-27):**
- L-1 is enforced by a database trigger: the recorded facts cannot change, and status may only move PENDING → VERIFIED/REJECTED/FAILED, VERIFIED → DISPUTED, DISPUTED → VERIFIED/REJECTED.
- L-4 is a CHECK constraint (`verified_by ≠ recorded_by`) as well as a use-case rule. Its rejection half (D3) is a use-case rule plus a backstop in the L-1 trigger `payment_transactions_guard` (migration 0056): a move to REJECTED is refused when the acting user (`app.user_id`) is `recorded_by`; a session without an acting user (worker, system) is not affected.
- L-7: refunds and reversals are ledger rows with `original_transaction_id`. Only a counted PAYMENT can be undone, and the sum of non-rejected undos never exceeds it (trigger + use case). Pending refunds count against the cap.
- A statement import announces every payment it creates with `payment.recorded`, and an item rejection announces the payment it rejects with `payment.rejected`, as the payment routes do. The worker then re-checks the order's export version (COD-12; REC-07, REC-08; since 2026-12-22).
- MATCHED is set only by statement reconciliation (6.8). Manual verification always gives MANUALLY_CONFIRMED and requires `evidence_ref`.
- L-6 transfers are not built yet; they come with order merge/split. The columns and CHECKs (`transfer_group_id`) are already in place.
- Cancelling an order that holds counted or pending money is refused with `ORDER_HAS_PAYMENTS` (FR-ORD-4). An approved request to cancel (step E2 of 11.E) waits for the refund instead (`waitsFor: REFUND`) and cancels the order as soon as the refund is verified. If the shop keeps the money, a person ends the request with `MONEY_KEPT`, and the order stays.

## 4. Payment status derivation
Payment status is **derived only**. It is stored in `order_payment_summaries` as a projection and is never user-editable. Evaluate top to bottom; the first match wins:

| # | Condition | Status | Blocks carrier submission |
|---|---|---|---|
| 1 | A REFUND with status PENDING exists | `REFUND_PENDING` | Yes |
| 2 | Any of: a PENDING / DISPUTED / MISMATCH transaction; a VERIFIED transaction still UNRECONCILED; a suspected duplicate (§6); overpayment > 0 | `PAYMENT_REVIEW_REQUIRED` | **Yes** (Rule D) |
| 3 | Counted refunds exist and net verified paid = 0 | `REFUNDED` | Yes, until the order is cancelled or re-confirmed by staff |
| 4 | Counted refunds exist and net verified paid > 0 | `PARTIALLY_REFUNDED` | No (COD recalculated; an approval whose COD changed becomes invalid — Rule E) |
| 5 | net verified paid = merchandise total (> 0) | `FULLY_PAID` | No |
| 6 | 0 < net < total and every counted PAYMENT has purpose DEPOSIT | `DEPOSIT_PAID` | No |
| 7 | 0 < net < total otherwise | `PARTIALLY_PAID` | No |
| 8 | net = 0 and the latest payment attempt is FAILED | `PAYMENT_FAILED` | Per policy `block_on_payment_failed` (default **false**: ships as unpaid COD) |
| 9 | net = 0 and policy `deposit_required = true` | `DEPOSIT_PENDING` | Per policy `block_without_required_deposit` (default **true**) |
| 10 | net = 0 | `UNPAID` | No (Rule C) |

Merchandise total = 0 (e.g. a free gift order) → status `FULLY_PAID`, COD 0, flagged `ZERO_VALUE_ORDER` for review.

## 5. COD calculation
```
outstanding_merch        = max0(merchandise_total − max0(net_verified_paid))   // a negative net counts as nothing paid
shipping_fee_to_collect  = (outstanding_merch = 0) ? 0                                  // Rule B, §8.4 — never on fully paid
                         : shippingPolicy.collectFromRecipient ? shipping_fee : 0       // default policy: 0
other_charges_to_collect = Σ approved other charges where policy.collectViaCod = true and outstanding_merch > 0  // default none
final_cod                = outstanding_merch + shipping_fee_to_collect + other_charges_to_collect
```

| Directive rule | Implementation |
|---|---|
| **A** partial deposit | final_cod = outstanding_merch = total − verified deposits − other verified payments. The deposit is never collected again. |
| **B** fully paid | outstanding_merch = 0 ⇒ shipping fee and other charges are forced to 0 ⇒ final_cod = 0. The order still appears in the export and the approval flow (EXCEL_EXPORT_SPECIFICATION §3). |
| **C** no verified payment | final_cod = merchandise total, plus a shipping fee only if the shop's approved policy says so. |
| **D** invalid or uncertain | Uncertain transactions are not counted, so COD is not reduced. Status is PAYMENT_REVIEW_REQUIRED and submission is blocked (ORDER_APPROVAL_WORKFLOW §4). |
| **E** refunds and reversals | Separate ledger events; COD recalculated; any approval covering an order whose `final_cod` changed is invalidated. |

**Shipping policy** (`automation_policies`, key `shipping_fee`; changes are versioned and audited):
- `fee_payer`: SHOP · RECIPIENT
- `collect_via_cod`: boolean (default false)
- `applies_to`: UNPAID_ONLY · UNPAID_AND_PARTIAL

The rule "fully paid ⇒ COD 0" cannot be changed by configuration.

**The COD of a parcel that is on its way** (`carrier_batch_results.cod_sent`) is what the carrier collects. It does not follow the order:
- A payment that is verified after the sending, or an approved change of the order (step E1 of 11.E, ORDER_APPROVAL_WORKFLOW §8d), moves `final_cod` in LSC only. The exception `POST_SUBMISSION_FINANCIAL_CHANGE` opens, and somebody changes the COD on the portal of the carrier. LSC never calls the carrier for it.
- When that is done for goods or money, the person writes down the COD that the portal shows. It has to be the COD that the change led to (`cod_after`), or the `final_cod` of that moment if a payment has moved it since; otherwise `409 COD_ON_PORTAL_DIFFERS`. Like every COD it comes from the calculator; the person only confirms it.
- `cod_sent` and `shipments.cod_amount` keep the first value. The number on the portal is kept with the outcome (`order_change_request_events.cod_on_portal`), so the COD statement of the carrier shows a difference for this parcel. Comparing it with the number on the portal is not built.
- **A cancelled order** keeps its lines, so its `final_cod` is not 0. Nobody compares it while its parcel is `CANCELLED` or `RETURNED`. If the parcel moves although somebody had recorded its cancellation (11.E-B4), the COD is compared again: `POST_SUBMISSION_FINANCIAL_CHANGE` opens when it differs, for example because the deposit has gone back. `MOVED_AFTER_CANCELLATION` opens in any case.

## 6. Duplicate and conflict detection
- **D-1:** the same `(provider, provider_transaction_ref)` is rejected at insert (L-2).
- **D-2:** two transactions on the same order with the same amount, same method and `occurred_at` within 10 minutes, at least one without a provider ref → `SUSPECTED_DUPLICATE` → review (rule 2). A finance reviewer resolves it by REJECTED or a confirmed distinct record.
- **D-3:** a bank statement line already matched to another order → `MISMATCH` → review.

## 7. Calculator interface
```ts
// packages/domain/financial/order-financial-calculator.ts  (pure, no I/O)
export interface FinancialInput {
  calcVersion: 'FIN-1';
  items: { quantity: number /* int ≥ 1 */; unitPrice: Money; lineDiscount: Money }[];
  orderDiscount: Money;
  transactions: LedgerTransaction[];          // full ledger of the order, any status
  shippingFee: Money;                         // quoted fee (may be zero)
  otherCharges: { code: string; amount: Money; collectViaCod: boolean; approved: boolean }[];
  policy: { shipping: ShippingPolicy; depositRequired: boolean; blockOnPaymentFailed: boolean; blockWithoutRequiredDeposit: boolean };
}
export interface FinancialSummary {
  calcVersion: 'FIN-1';
  merchandiseTotal: Money; verifiedPaid: Money; verifiedRefunded: Money; netVerifiedPaid: Money;
  verifiedDeposits: Money; pendingAmount: Money;           // informational only, never subtracted
  outstandingMerchandise: Money; overpayment: Money;
  shippingFeeToCollect: Money; otherChargesToCollect: Money; finalCod: Money;
  paymentStatus: PaymentStatus; blocksSubmission: boolean;
  reasonCodes: ReasonCode[];                               // ordered, see §8
  countedTransactionIds: string[]; ignoredTransactions: { id: string; reason: ReasonCode }[];
  inputHash: string;                                       // sha256 of canonical input
}
export function calculate(input: FinancialInput): FinancialSummary;
```

## 8. Reason codes
`COD_REMAINING_BALANCE` · `COD_ZERO_FULLY_PAID` · `COD_FULL_UNPAID` · `SHIPPING_FEE_EXCLUDED_FULLY_PAID` · `SHIPPING_FEE_COLLECTED_BY_POLICY` · `PENDING_TXN_IGNORED` · `UNRECONCILED_TXN_IGNORED` · `DISPUTED_TXN_IGNORED` · `FAILED_TXN_IGNORED` · `REJECTED_TXN_IGNORED` · `DUPLICATE_PROVIDER_REF` · `SUSPECTED_DUPLICATE` · `OVERPAYMENT_DETECTED` · `REFUND_APPLIED` · `REFUND_PENDING` · `REVERSAL_APPLIED` · `TRANSFER_APPLIED` · `DEPOSIT_REQUIRED_MISSING` · `ZERO_VALUE_ORDER`.

## 9. Calculation versioning
- Every summary and export item stores `calc_version`.
- Changing any formula, derivation rule or default policy semantics requires:
  1. a new version (`FIN-2`, …);
  2. a changelog entry here;
  3. golden tests for both versions;
  4. founder approval.
- Already-approved snapshots keep the version they were approved under.

**FIN-1 clarification (2026-11-27, before first release):**
- **What the property test found:** F-6, in CI run #9 — with more refunded than paid (net < 0), `total − net` exceeded the merchandise total, and the "unpaid" shipping test (`net = 0`) failed, so a refund could *lower* COD.
- **Rule now:** net < 0 is treated as nothing paid for COD, and still forces PAYMENT_REVIEW_REQUIRED.

## 10. Invariants (property-tested, ≥ 10,000 runs each)
| ID | Invariant |
|---|---|
| F-1 | 0 ≤ final_cod; and outstanding_merch ≤ merchandise_total (always, including net < 0) |
| F-2 | Adding a PENDING / FAILED / REJECTED / DISPUTED / UNRECONCILED transaction never changes final_cod |
| F-3 | The order of transactions in the input does not change the output |
| F-4 | outstanding_merch + min(net, total) = total |
| F-5 | outstanding_merch = 0 ⇒ final_cod = 0 |
| F-6 | A counted refund of x never decreases final_cod (it can only increase it or leave it unchanged) |
| F-7 | Transfers preserve Σ net verified paid across the orders involved |
| F-8 | Output is identical for identical input (determinism; inputHash stable) |

## 11. Mandatory test cases (directive §17)
| ID | Input | Expected |
|---|---|---|
| COD-01 | total 800,000; counted DEPOSIT 200,000 | final_cod 600,000; DEPOSIT_PAID |
| COD-02 | total 800,000; counted 800,000 | final_cod 0; FULLY_PAID |
| COD-03 | total 800,000; no transactions | final_cod 800,000; UNPAID |
| COD-04 | total 800,000; PENDING 200,000 | final_cod 800,000; PAYMENT_REVIEW_REQUIRED; blocksSubmission |
| COD-05 | same provider ref recorded twice | second insert rejected; final_cod 600,000 |
| COD-06 | counted 200,000 then counted REVERSAL 200,000 | net 0; final_cod 800,000; REFUNDED |
| COD-07 | counted 800,000, counted REFUND 100,000 | net 700,000; final_cod 100,000; PARTIALLY_REFUNDED |
| COD-08 | counted 900,000 | overpayment 100,000; final_cod 0; PAYMENT_REVIEW_REQUIRED |
| COD-09 | fully paid order in a livestream | present in File A *All Orders* + *Fully Paid*, and in File B with COD 0 |
| COD-10 | deposit order in a livestream | File A *Deposit* and File B show COD 600,000 |
| COD-11 | order with PAYMENT_REVIEW_REQUIRED in a batch | approval of that order refused; carrier mock receives 0 calls |
| COD-12 | approved order, then a payment is verified | approval invalidated; submission refused until re-approved |
| COD-13 | fully paid, policy collects shipping from recipient | final_cod 0 (shipping not added) |
| COD-14 | unpaid, policy collects shipping 30,000 | final_cod 830,000; reason SHIPPING_FEE_COLLECTED_BY_POLICY |
