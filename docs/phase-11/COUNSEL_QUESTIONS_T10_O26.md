# Questions for counsel: retention, anonymisation and erasure (ADR-016 T-10 and O-26)

A draft for the founder to send; counsel has not seen it and nothing here is legal advice or a legal conclusion. Source: [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.8 and D2.8. The platform is a multi-tenant SaaS for Vietnamese livestream sellers; each seller (tenant) holds its customers' data, and LSC runs the platform. **The founder should also say who is the controller and who is the processor for each flow; the repository does not decide that.**

## What the system does today (so counsel can check the premise)
- A data-subject request (DSR) erases or anonymises the customer profile, addresses, identities, comments and webhook payloads.
- **Never erased:** money, payments and the audit chain (erasure pseudonymises; D2.8).
- If an order is carrier-locked (a live carrier row), the order is not modified. If an order is open, only the minimum data it needs is kept (`OPEN_ORDER`). Data needed for reconciliation and proof of transaction is kept (`RETENTION_REQUIRED`).
- The DSR record and the answer to the requester must list, per kept field: the reason, the purpose, the legal basis and the date or condition of the next review. **Today the legal basis cannot be filled in.**

## Questions
1. **Fields kept for reconciliation and proof of transaction.** Which of these may be kept after an erasure request, and on what legal basis: order reference, amounts, COD, waybill, recipient name, phone, address line, province and ward codes?
2. **Retention periods.** For each of those fields, how long (accounting records, tax, e-commerce, consumer protection, carrier disputes)? Which law sets each period?
3. **Open orders.** Is keeping the delivery snapshot of an open order until delivery or cancellation a lawful reason to refuse part of an erasure request, and what must the answer to the requester say?
4. **Carrier-locked orders.** The carrier already holds the recipient data. What must we tell the requester, and can the data in our own record be anonymised after the parcel is delivered, before the retention period ends?
5. **Pseudonymisation vs deletion.** Is replacing identifying fields with a one-way value (the order stays, the person is not identifiable) enough, or must some fields be deleted?
6. **Anonymisation when retention ends.** When may the kept data be anonymised or deleted, and who must be notified?
7. **Audit chain.** The audit log is append-only and hash-chained and cannot be edited. It may contain identifiers. What may it hold, and what must it not hold?
8. **Format and time limit of the answer.** What must the written answer contain, and by when must it be given?
9. **Sellers as controllers.** Which of these duties fall on the seller and which on LSC, and what must the platform terms say?

## What counsel's answers would change in the system
The list of kept fields and the periods become configuration of the 11.I retention process; the legal basis and the review date go into the DSR record. No code depends on an answer yet; Phase 11 implementation has not started.
