# Task Record — web W3: resolve an open hold from the order page

## Plan
- Stacked on W2 (`phase-11/web-roles-ui`), itself on W1. Scope: apps/web only; no API, migration or OpenAPI change.
- The order page shows a form on an OPEN hold: decision (`EXTRA_WAYBILL_CANCELLED`, `NO_DUPLICATE`), reason, evidence file (PNG, JPEG or PDF, up to 2 MB, read in the browser and sent as base64) and the 6-digit code of the authenticator app.
- The TOTP code belongs to the second request of the step-up, so the BFF route `/bff/hold-resolution` asks for the `shipment_hold_resolve` challenge on the order and sends the resolution with it in one call. The code is only forwarded. An Idempotency-Key is made once per form and renewed after a success or a lost response. It does not make a retry safe after a lost response (a retry carries a new challenge, so the API would answer IDEMPOTENCY_CONFLICT); the form then asks the user to reload and look at the hold.
- The API still decides everything (resolver role, separation of duties, step-up, evidence); its code is shown as a Vietnamese message.
- Out of scope: ResolveCarrierOutcome (W4), reading evidence back, a list of open holds.

## What changed
- `src/lib/hold-resolution.ts` (+ tests HRS-W1..W4), `src/app/bff/hold-resolution/route.ts`, `orders/[id]/hold-resolution-form.tsx`, `orders/[id]/page.tsx` (form shown when the hold is OPEN).

## Evidence
- `npm run ci` and `next build`: see Local CI below.
- By hand on a throwaway database: the owner reported a late waybill; a shop manager holding the resolver role opened the order, chose "Không có đơn trùng", gave a reason, a small PDF and the code; the hold became "Đã giải quyết · ca 1" with the resolution event and "có bằng chứng".

## Limits
- Refusals (wrong code, separation of duties, a non-eligible user) were not clicked by hand; the API tests cover them and the messages are unit-tested only by presence. No browser end-to-end test. The form is shown to anyone who can read an open hold, and the API refuses the rest.

## Local CI
- `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 17); `next build` lists `/bff/hold-resolution`. Rerun after the review fixes: see the last line of this section.
- After review fixes: `npm run ci` exit 0 (web 17).

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: the idempotency claim (above), no `catch` on a failed or lost request, missing texts (MFA_NOT_ENROLLED, quota, idempotency codes), a hint about who may resolve. Not changed: the code is cleared after any API refusal; a non-JSON API body throws in `api()` as elsewhere.
