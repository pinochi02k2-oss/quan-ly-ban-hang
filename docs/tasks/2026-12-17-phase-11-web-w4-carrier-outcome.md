# Task Record — web W4: manual carrier rows, reconciliation request and outcome resolution

## Plan
- Stacked on W3 (`phase-11/web-hold-resolution`). Scope: apps/web only; no API, migration or OpenAPI change (the submissions route already returns the result `id`, `clientOrderCode` and `carrierCode`).
- The batch page lists the version's carrier rows in MANUAL_RECONCILIATION or MANUAL_SUBMITTING (up to 20, one `resolution-status` call each, for a caller with `shipments.dispatch`). Per row: open a reconciliation request (a reason), or, when one is open and the caller holds `carrier.reconciliation.resolve`, resolve it: outcome (FOUND with waybill and whole-đồng COD, or CONFIRMED_ABSENT), reason, evidence file, six-digit code. The "awaiting independent resolver" state is shown.
- BFF routes `/bff/reconciliation-requests` and `/bff/carrier-resolution` (challenge `carrier_outcome_resolve` on `carrier_result`, then the resolution in the same call). COD stays a decimal string; nothing is computed in the browser.
- Shared `src/lib/evidence.ts` (check, base64, body shape); `hold-resolution.ts` re-exports it. The W3 hold form keeps its own copy of `toBase64` (changing it needs a bracketed path; left for later).
- Out of scope: a list of all manual rows across batches, reading evidence back.

## What changed
- `src/lib/evidence.ts`, `src/lib/carrier-outcome.ts` (+ tests COR-W1..W4), the two BFF routes, `batches/carrier-resolution-panel.tsx`, `batches/[id]/page.tsx`, `hold-resolution.ts` (re-export), TEST_STRATEGY row.

## Evidence
- Local CI: `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 21); `next build` lists both new routes. After the review fixes the same run is repeated: see the last line.
- After review fixes: `npm run ci` exit 0 (web 21).
- By hand on a throwaway database (the row was made manual with SQL as superuser, because the simulator cannot produce one): the owner opened a request from the batch page; the form to resolve was not offered to the owner; a shop manager with `carrier_outcome_resolver` resolved it as FOUND with a PDF; the row left the manual list and its waybill appeared.

## Limits
- Refusals, CONFIRMED_ABSENT (needs a verified absence in the API) and the awaiting message were not driven by hand. No browser end-to-end test. Up to 20 manual rows per page.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: error texts that spoke of holds are overridden for the carrier forms (and a test that they do not mention holds); waybill and COD are cleared when the outcome changes (a hidden stale value blocked CONFIRMED_ABSENT); rows that could not be read, or beyond 20, are announced instead of dropped. Not changed: a non-JSON API body throws in `api()` as elsewhere; the file input is reset only on success, which is enough while the row leaves the list.
