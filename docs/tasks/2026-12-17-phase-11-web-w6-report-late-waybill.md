# Task Record — web W6: report a late waybill from the order page

## Plan
- Stacked on W5 (`phase-11/web-file-b`). Scope: apps/web only; no API, migration or OpenAPI change. The reconciliation-request form was already built in W4 (batch page), so W6 is only the report of a late waybill (`POST orders/:id/hold-reports`).
- The order page shows the form to a caller with `shipments.reconciliation.report_late_success` (read from `/me`; the API checks it again). BFF `/bff/hold-reports` validates origin, order id, key and the three texts, and forwards with an Idempotency-Key made once per form and renewed after a success or a lost response.
- The result says what happened (hold opened, reopened or evidence added), the case number, how many live carrier rows were found (a duplicate risk) and that the reporter cannot resolve the hold.

## What changed
- `src/lib/late-report.ts` (+ tests LAT-W1..W3), `src/app/bff/hold-reports/route.ts`, `orders/report-late-waybill-form.tsx`, `orders/[id]/page.tsx`, TEST_STRATEGY row.

## Evidence
- Local CI: `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 28); `next build` lists `/bff/hold-reports`. After the review fixes: `npm run ci` exit 0 (web 28).
- By hand on a throwaway database: the owner reported a waybill; the page read "Đã mở hold cho đơn này (ca 1)" with one live carrier row not yet settled.

## Limits
- A second report, refusals and the permission-hidden state were not driven by hand. No browser end-to-end test.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: the form text claimed the order had been submitted, but the API does not check it (any order the caller can read can be put on hold), so the text now says so; the summary and the form say that whoever adds evidence to an open hold also cannot resolve it; an unreachable OPERATOR_NOT_ALLOWED text removed (the API has no operator check on this route). Not changed: the reason is a single-line input; the form is silently absent when `/me` fails (the API checks the permission anyway).
