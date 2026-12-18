# Task Record — ONE-22: E-1, E-2, E-5 for a person's ABSENT

## Plan
Founder (2026-12-18, "viết test còn thiếu"): the last open part of ONE-22. ADR-016 W-2 requires every ABSENT, by the system or by a person, to meet E-1 … E-5; `ResolveCarrierOutcome` checked only E-3 and E-4 and said E-1, E-2, E-5 "hold by construction".

## What changed
- `ResolveCarrierOutcome.requireAbsenceEvidence`: computes the five criteria as the system lookup does (E-1: the row's account exists, is the row's, and is of the row's carrier; E-2: the row's client code is `clientOrderCode(tenant, export item)`; E-3; E-4; E-5 recorded true, enforced by the database), refuses `ABSENCE_EVIDENCE_INSUFFICIENT` with the criteria when any fails (now through `ResolverRefused`, so the refusal is audited as `carrier.resolution_refused` with the criteria; before, this refusal was thrown as a plain conflict and left no audit record), and returns them for the audit (`absence` in `carrier.outcome_resolved`).
- `resolution.test.ts`: one test (accepted with the audit; E-1 refused; E-2 refused; E-5 database refusal). The negative rows are produced by a superuser with triggers off, because the facts are immutable and no code path produces them.
- TEST_STRATEGY ONE-22 row.
- `PROJECT_STATUS.md`: the tracker row now names the work of PR #103, #104 and this PR (a gap HANDOFF listed under "Not done").

## Local CI
- `npx vitest run test/resolution.test.ts -t ONE-22`: 1 passed. Mutations: E-1 or E-2 forced true makes it fail (source restored).
- Full `npm run ci` exit 0 before the review fixes (db 283, API 878 passed with 6 skipped, web 29); after them: exit 0 again (same counts).

## Reviews
Sonnet: "Ready after fixes", no HIGH. Checked: every API row's code is built by `clientOrderCode(tenant, export item)` (submission, File B start, result import), so E-2 refuses no legitimate row; the tenant is right; `criteria` in the 409 is five booleans; the web form keys on the code and is unchanged. Fixed: a refused ABSENT now leaves an audit record with the criteria; the test pins `meta.criteria` and checks the refusal audit; the E-5 wording says it is the database index; the TEST_STRATEGY row no longer repeats a limit. Left (LOW): E-2 depends on the code format; a comment in the code says so.

## Limits
- E-1 for a person checks the row against its account; it cannot check which portal or account the person actually looked at (the evidence file shows that).
- The negative cases need forced facts; in normal operation E-1 and E-2 hold, so the checks are a guard.
- GitHub CI not yet run.
