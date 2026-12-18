# Task Record — web: download a hold evidence file from the order page

## Plan
Founder (2026-12-17, "Làm nút tải"): a link on the order page for each hold event with a stored file, using the API route `GET /orders/:id/hold/events/:eventId/evidence` (branch `phase-11/hold-evidence-read`).

## What changed
- `apps/web/src/lib/holds.ts`: `isUuid`, `holdEvidenceHref` (+ `holds.test.ts` HLD-W4).
- `apps/web/src/app/bff/hold-evidence/route.ts`: GET with `?order=&event=` (query parameters, so the path has no `[id]`), UUID check, passes the bytes, `content-type`, `content-disposition`, `content-length` and `x-content-sha256` through with `no-store` and `nosniff`.
- `apps/web/src/app/app/orders/[id]/page.tsx`: "Tải bằng chứng" link when `hasEvidence`.
- TEST_STRATEGY: HLD-W4 row; the W1 row's test count marked as the W1 count.
- No API, route or OpenAPI change.

## Local CI
`npm run ci` exit 0 (db 283, API 871 passed with 6 skipped, web 29); before it: web typecheck, lint, 29 web tests and `next build` (route `/bff/hold-evidence` listed).

## Reviews
Sonnet: "Ready after fixes", no HIGH. Fixed: the HLD-W4 row claimed what only the route does (now "not covered"); stale test count in the W1 row; the route comment explains why there is no Origin check (a link click sends none; the session cookie is `SameSite=Strict`, as for the export-file download). Left: an API error is shown as raw JSON in the tab (as for export files).

## Limits
Not driven in a browser; no test of the BFF route. The founder stages `orders/[id]/page.tsx` by hand (hook ADR-021 row 29).
