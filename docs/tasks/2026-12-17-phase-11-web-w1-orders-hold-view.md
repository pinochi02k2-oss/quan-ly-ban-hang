# Task Record — web W1: orders list and an order page with its hold (read only)

## Decision and plan
- Under the founder's delegation of 2026-12-12 (plans are written and reviewed by agents; hard stops stay). Plan reviewed in a separate context (Sonnet) before any code. Its findings changed the plan:
  - no new API route: the API has no list of holds or of results awaiting reconciliation, but `GET orders`, `GET orders/:id` and `GET orders/:id/hold` are enough for a first screen;
  - a list route needs the same permission as the single read, no N+1 and no log flood; so lists are left for a later slice, if an inbox is wanted;
  - the step-up screens (hold resolution, carrier outcome) share a form and an evidence upload, so they are one later slice, and the role and TOTP management screen comes before them.
- Slices after W1 (each its own PR): W2 role grant/revoke and TOTP in the members page; W3 hold resolution and carrier-outcome resolution with step-up; W4 File B start and import; W5 report-late-waybill and reconciliation-request forms; then an inbox, only if the founder wants one.

## What changed (apps/web only; no API, migration or OpenAPI change)
- `/app/orders` (list: status, payment, final COD, lines, created) and `/app/orders/[id]` (lines, money, warnings, whether a delivery address exists, and the hold panel with its events); navigation item "Đơn hàng" for `orders.read`.
- `src/lib/holds.ts` labels and helpers with `holds.test.ts`; `navigation.test.ts` NAV-04.
- The page never shows the delivery address or any file of evidence. A refusal of the API (403 on the hold) is shown as a refusal; 404 as "no hold".
- TEST_STRATEGY row NAV-04, HLD-W1..W3.

## Evidence
- `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 10); `npm run build -w @lsc/web` succeeds with both new routes.
- By hand on a throwaway database (disposable PostgreSQL, API :3000, web :3001, stopped afterwards): the list shows three orders; the owner's order page shows the "no permission" message for the hold; a shop manager given the dedicated resolver role sees "Đang giữ đơn · ca 1" with the "Mở hold" event and its reason.

## Limits
- No browser end-to-end test; the pages are server components checked by hand and by build and types.
- The 404 and "no hold" paths were not shown by hand.
- The list is the API's first 50 orders (no paging in the screen).

## Reviews
- Separate-context code review (Sonnet): "Ready", no HIGH or MEDIUM; types match the API, no PII or evidence is rendered, the 401 is handled by the layout. Fixed: an id that is not a UUID (API 400) shows "not found"; the hold "no permission" message is a status, not an alert (it is the normal case for most users); a space before the evidence badge. Not changed: a non-JSON API body throws in `api()` as on the other pages.
