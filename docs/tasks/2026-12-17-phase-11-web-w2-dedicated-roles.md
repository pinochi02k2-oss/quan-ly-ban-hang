# Task Record — web W2: grant and revoke dedicated carrier roles on the members page

## Plan
- Stacked on W1 (`phase-11/web-orders-view`). Plan review of 2026-12-17 asked for the role screen before the step-up forms: the resolver screens need a member who holds the role.
- Scope: apps/web only; no API, migration or OpenAPI change. The API routes `POST members/:id/dedicated-roles/grant|revoke` already exist.
- The page shows a "Vai trò chuyên biệt" panel per member only for a caller with `members.manage`; the API still decides everything (owner only, eligibility, exclusive group, no self-grant). A refusal is shown with a Vietnamese message keyed by the API's code.
- Out of scope: the TOTP enrolment screen (the login page already enrols on first login), and the own-role give-up route `POST auth/dedicated-roles/revoke`.

## What changed
- `src/lib/dedicated-roles.ts` (+ test ROLE-W1..W3), `src/app/bff/dedicated-roles/route.ts` (same-origin, UUID, role in the known three, reason 3–500 chars), `members/dedicated-role-panel.tsx`, `members/page.tsx`.

## Evidence
- `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 13); `next build` lists `/bff/dedicated-roles`.
- By hand on a throwaway database: the panel shows for the owner; granting the resolver role to the shop manager works (role badge and "(đang giữ)" appear); granting to shop_admin is refused with "chưa đủ điều kiện".

## Limits
- Revoke and the exclusive-group conflict were not clicked by hand (the API tests cover them). No browser end-to-end test. The three role codes are a copy of the API's list (the unit test pins only the copy; the API rejects an unknown code, and a new API role needs the copy updated, or the BFF answers 400). The role badges of dedicated roles now show the Vietnamese label instead of the code; no existing test looks for the code. If `/me` fails the column is simply hidden.

## Reviews
- Separate-context review (Sonnet): "Ready", no HIGH or MEDIUM. Fixed: a comment that overstated the check, a double-click guard, per-member accessible names. Not changed: a non-JSON API body throws in `api()` as on other BFF routes.
