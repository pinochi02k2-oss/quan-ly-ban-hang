# Task Record — web W5: File B start and result-file import on the batch page

## Plan
- Stacked on W4 (`phase-11/web-carrier-outcome`). Scope: apps/web only; no API, migration or OpenAPI change. `R13_SWITCHED_ON` stays `false` (a hard stop): the start therefore shows the API's refusal `FILE_B_START_NOT_ENABLED`.
- Batch page, for a version APPROVED / PARTIALLY_APPROVED / PARTIALLY_SUBMITTED / SUBMITTING:
  - "Bắt đầu nộp File B" (caller with `batches.submit_file_b`, version APPROVED or PARTIALLY_APPROVED): shipping account, six-digit code. BFF `/bff/file-b-start` asks for the `file_b_start` challenge on the version, then posts the start in one call; the code is only forwarded.
  - "Nhập file kết quả của hãng" (caller with `shipments.dispatch`): carrier code and a CSV read in the browser as text (≤ 2,000,000 characters). BFF `/bff/carrier-results-import`.
  - The list of imported files with matched / review counts and the lines that need review (up to 50 per file).
- Out of scope: reading the File B file back, the "report late waybill" form (next slice).

## What changed
- `src/lib/file-b.ts` (+ tests FBW-W1..W3), the two BFF routes, `batches/file-b-panel.tsx`, `batches/[id]/page.tsx`, TEST_STRATEGY row.

## Evidence
- Local CI: `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 24); `next build` lists both new routes. After the review fixes: `npm run ci` exit 0 (web 25).
- By hand on a throwaway database: see the TEST_STRATEGY row FBW-W1..W3 (start refused with the switch message; import of a two-line CSV: one matched with its waybill shown, one listed for review).

## Limits
- A successful File B start cannot be shown while the switch is off. The import was shown on the old (non-File-B) channel. No browser end-to-end test.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: the start message was inside the form that unmounts after a start (now outside); hold texts leaked into File B (the map no longer spreads them; FORBIDDEN and NOT_FOUND are File B's own); wrong texts for IDENTITY_UNVERIFIED and VERSION_NOT_IMPORTABLE and a missing one for ORDER_HOLD_OPEN; the file input is reset after an import; a byte cap on the CSV (the API body limit is 3 MB); an order reference of a row to review is shown only if it looks like one (a wrong column could hold a name or address) and the page says when only part of the rows are listed; the code is cleared after a network failure; a hint when there is no active account. Not changed: the `detail` code of a review row is shown raw (in parentheses); a non-UTF-8 CSV is accepted with replacement characters; the panel is hidden without `shipments.read`.
