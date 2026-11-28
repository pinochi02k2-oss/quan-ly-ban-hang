# ADR-013 — Follow-up calls under lock, and usage metered by the database

**Status:** Proposed · 2026-11-28 · Phase 9 (steps 9.5 and 9.7). Presented with the Phase 9 report for the founder's acceptance.

## Context
1. The carrier port says calls are made outside database transactions ("write before call", ORDER_APPROVAL §7). That rule protects `createOrder`: an unknown outcome must be looked up, never resent, and a long transaction must not hold locks during a carrier call.
2. Shipper follow-up (directive §12) has a stronger requirement: **never contact after a stop condition** (FUP-03). The stop can come from the tracking consumer, from staff, or from a withdrawn account, and it can arrive at any moment.
3. Usage metering (FR-BIL-1) must count every order, sent message and provider AI call. Many code paths create orders (manual, live comments, AI-accepted proposals).

## Decision
1. **A follow-up request is the one carrier call made inside a transaction.** The run:
   - locks the follow-up and then the shipment;
   - checks every stop condition;
   - records the attempt;
   - makes the request;
   - commits.

   A concurrent stop waits for the lock, so no request can go out after a stop is committed. If the request fails, the attempt rolls back and is retried on the next tick, which can mean one duplicate reminder. That harm is small and accepted. A database trigger also refuses any attempt once the follow-up is stopped or the shipment is final.
2. **Usage is metered by database triggers** (`usage_meter_order`, `usage_meter_message`, `usage_meter_ai`) in the creating transaction, once per source (`UNIQUE (tenant_id, metric, source_ref)`). The application only reads `usage_records`.
3. **Seat and channel limits are enforced by triggers** as a backstop. The API checks channels first so it can answer with a clean 409.

## Consequences
- `createOrder` and every other carrier call keep the "outside transactions" rule. The exception is limited to `requestFollowUp` and is documented on the port.
- **Business rules in the database:** these triggers are part of the schema contract. They are covered by tests that write directly with the admin role (FUP-03, BIL-02/03).
- **Metering is complete by construction:** a new order path cannot skip it. A new metric needs a migration.

## Verification
- FUP-03: a re-check under the lock, a refused late insert, and a concurrent resolve against the run.
- BIL-02: metered orders equal the orders created in the month, with no duplicates.
- BIL-03: the database refuses a channel or seat over the limit.
