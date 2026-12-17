# Task Record — read a stored hold evidence file

## Plan
Hold evidence (PDF, PNG, JPEG) was stored by `ResolveHold` but could not be read back ("not built" in HANDOFF). Add `GET /orders/:id/hold/events/:eventId/evidence`.

## What changed
- `ReadHoldEvidence` (order found, then `read_evidence`, then the event of this order's hold; bytes re-hashed against the key digest and type; audit `order.hold_evidence_read` with event, case and digest, no key), repository `eventOfOrder`, controller route (attachment, no-store, nosniff, X-Content-SHA256), module registration.
- `openapi.json` and `apps/web/src/lib/api-types.ts` regenerated. API_SPECIFICATION, SECURITY_AND_PRIVACY, TEST_STRATEGY (HOLD-22).
- `test/support/cross-tenant.ts`: extra path parameters get random UUIDs (the helper only replaced `:id`).
- No migration, no web screen.

## Local CI
`npm run ci` exit 0: db 283, API 869 passed with 6 skipped, web 28 (before the review fixes; HOLD-22 re-run after them, see below).

## Reviews
Sonnet: "Ready after fixes", no HIGH. Fixed: nosniff asserted, order-without-hold case, event id in the 500 error text, HOLD-22 row order and wording, comment on the helper. Left: a missing stored file or malformed key has no test; a corruption 500 is not audited (only the error text names the event).

## Limits
Only the PDF path is tested; no real object store; no web download button; GitHub CI not yet run.
