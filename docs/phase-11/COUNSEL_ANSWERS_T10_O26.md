# Counsel input on retention, anonymisation and erasure (ADR-016 T-10, O-26)

**Source and status.** Given in chat on 2026-12-04 by the founder, who said they are both the lawyer and the decision-maker, as an answer to [COUNSEL_QUESTIONS_T10_O26.md](COUNSEL_QUESTIONS_T10_O26.md). It is recorded as the founder's legal input. **The engineering agent did not check any law, article number or period quoted below; they are the founder's.** It is not yet in ADR-016, not designed and not implemented. Phase 11 implementation has not started.

**Round 2 (same day):** the founder answered the eight points of section 9 below; see [COUNSEL_DECISIONS_T10_O26_ROUND2.md](COUNSEL_DECISIONS_T10_O26_ROUND2.md). Where round 2 differs from this file (the model, the moment of erasure, the 72-hour wording), round 2 applies.

## 1. Fields, action on an erasure request, and basis (as given)
| Field | Action | State after | Basis given |
|---|---|---|---|
| `order_id` | KEEP | unchanged, apart from PII | accounting and tax record duties (Luật Kế toán 2015); exception to erasure for a legal obligation (Luật BVDLCN 91/2025/QH15) |
| `amount`, `cod_amount` | KEEP | unchanged | same (revenue, fee and COD reconciliation records) |
| `tracking_code` | KEEP | unchanged | same (delivery record; Luật Bưu chính) |
| `province_code`, `ward_code` | KEEP | administrative codes only | regional statistics; once the detailed address, name and phone are erased the person is not identifiable |
| `recipient_name`, `phone_number`, `street_address` | HARD ERASE (overwrite NULL) | after reconciliation is complete | personal data (Điều 2, Điều 14 Luật BVDLCN 91/2025/QH15); no basis to keep once the purpose is over and erasure is requested |

## 2. Retention periods (as given)
- **Reconciliation and record fields:** at least 5 years if kept as a delivery list or management record not used to post the books (Điều 12 NĐ 174/2016/NĐ-CP); at least 10 years if an electronic record used directly to post the books, prepare financial statements and settle tax (Điều 41 Luật Kế toán 2015, Điều 13 NĐ 174/2016/NĐ-CP).
- **Identifying fields:** kept only during delivery and the period for claims on the postal or transport service (at most 6 months under Luật Bưu chính, or by contract). On a valid erasure request: erase on the main system within 72 hours of verifying the request, or within 72 hours of the order reaching "reconciliation complete".

## 3. Open orders and orders handed to a carrier (as given)
- PII may be kept until all three hold: (1) delivery has ended (DELIVERED, or RETURNED successfully); (2) COD and shipping fee are reconciled (RECONCILED); (3) the basic claim and return period has ended.
- Mechanism: a flag `deletion_pending = true`; when RECONCILED completes, a cron job overwrites the PII fields with NULL.
- The reply must: confirm the request was received; say that the listed order ids cannot be erased yet because they are in transit or awaiting financial reconciliation (with the basis: needed to perform the contract and reconcile debts); commit to erasing all PII of those orders permanently within 72 hours after reconciliation.

## 4. Anonymisation instead of erasure (as given)
**A one-way hash alone is NOT enough** (a Vietnamese phone number has a small space and can be reversed by rainbow table or brute force; data that can be traced back is only pseudonymised and is still personal data). Required: either (1) hard erase of the three columns, or (2) if matching or fraud checks are needed, HMAC-SHA256 with a secret pepper held in an independent KMS or HSM and a **per-record salt**, and on erasure delete that record's salt (crypto-shredding).

## 5. Audit log (as given)
- **Allowed:** `log_id`, `request_id`, `target_order_ids` / `tracking_codes`, `internal_subject_id` (random UUID not tied to personal data), `executed_by`, `executed_at`, `wiped_fields` (column names).
- **Forbidden:** name, phone, home address, email, or the original IP address of the requester.

## 6. Time limit and content of the answer (as given)
- **Time limit:** at most 72 hours from a valid request (Luật BVDLCN 91/2025/QH15, NĐ 356/2025/NĐ-CP). Erasure on the main system must be done in 72 hours. Data in backups or complex archives may take more time (not over 15 to 30 days), and the first 72-hour notice must give the reason and the expected date.
- **Content:** (1) the result: the fields erased from the main system and the plan for overwriting backups; (2) a notice that erasure requests were forwarded to related third parties (carriers, payment gateways); (3) the kept data and its basis (`order_id`, `amount`, `cod_amount`, `tracking_code`, with the accounting or tax basis, or open orders awaiting reconciliation); (4) a risk warning (Điều 14): after erasure the requester cannot look up order history or claim support or warranty by the old phone or name.

## 7. Controller and processor (as given; the model is not chosen)
- **Model 1** (LSC is a SaaS order platform or a carrier-connection intermediary acting for the seller): seller = controller, LSC = processor. A direct request from a buyer moves to `WAITING_SELLER_APPROVAL` and the seller is told at once, unless the LSC-seller contract already authorises LSC to act.
- **Model 2** (LSC itself provides postal or transport service, issues waybills, collects COD): seller and LSC are independent controllers. LSC verifies, erases and answers within 72 hours without the seller's approval.
- **Which model LSC is has not been stated.** That is the founder's choice (see section 9).

## 8. Further controls (as given)
1. **Identity check before erasure:** the requester is verified as the owner of the phone or order (OTP by SMS or Zalo ZNS, or account login) before the 72 hours start.
2. **Backup suppression:** backups expire or are overwritten on a cycle (for example 30 days), and a `suppression_list` (only the `order_id` of requested erasures) lets a restore from an old backup re-run the erasure for those orders.

## 9. Where this meets the repository (engineering reading, not legal)
Each point is a difference between this input and what ADR-016 and the code say today. None is decided.
1. **Which model?** Sections 7 and the whole flow differ by model. The repository does not say which one LSC is. Needs the founder's choice.
2. **Carrier-locked orders.** ADR-016 says a carrier-locked order is **not modified at all** (§3.8). This input erases PII after RECONCILED. Both can hold only if erasure waits for the carrier row to leave the "live" state; that boundary is not defined.
3. **Condition (3) vs the trigger.** Section 3 requires the end of the claim and return period, but the cron job fires on RECONCILED. If the claim period ends later than RECONCILED, they disagree. Needs the founder's rule (and the length of that period).
4. **Hard erase vs pseudonymise.** ADR-016 D2.8 and `SECURITY_AND_PRIVACY` §5 say erasure pseudonymises and `redaction_once` makes it final; this input asks for NULL. The existing `ship_phone_hmac` is a lookup value; section 4 says an HMAC with a per-record salt is needed if matching must stay. Whether `ship_phone_hmac` must change is open.
5. **Not covered by this input** and still on the "Open for counsel" list of `SECURITY_AND_PRIVACY` §5: export snapshots and stored Excel files (they hold names, phones and addresses and are immutable evidence), and bank-statement lines that may hold payer names. The matrix says nothing about them.
6. **72 hours and the verification step.** The 72 hours start after verification (section 8.1); the system has no such step for a buyer today. The existing erase use case is run by staff (`tenant.settings_manage`).
7. **Third parties and backups.** Forwarding erasure requests to carriers and payment gateways, a suppression list and a backup cycle do not exist in the repository. Backups are an operations matter.
8. **`WAITING_SELLER_APPROVAL`, `deletion_pending`, `suppression_list`** are new names; nothing like them exists. They would need ADR-016 design and a migration.
