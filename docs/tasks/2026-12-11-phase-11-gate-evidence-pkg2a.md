# Task Record — gate evidence, package 2a (ROL-20, ROL-28; STP-08 partly)

## Founder decision
- Plan approved on 2026-12-11 ("Duyệt theo đề xuất", Q1–Q4 as recommended):
  - Q1: package 2 split into 2a (tests only) and 2b (the R-10 S1 order lock and ONE-18, with its own plan).
  - Q2: ROL-20 covers both `ResolveCarrierOutcome` and the File B start.
  - Q3: STP-08 stays partial if the whole lock rank cannot be proven.
  - Q4: one PR.

## Finding that shaped the split
- ADR-016 R-10 (S1) says the submission holds the order `FOR SHARE` until the REQUESTING row is written.
- The code does not do it: `SubmitApprovedItem` reads the order in `stillFresh` without a lock, then inserts the REQUESTING row.
- So ONE-18 (and ONE-13) need the mechanism first. They are package 2b, not in this change.

## What changed (tests and documents only)
- No business code, no migration, no API change. `R13_SWITCHED_ON` stays `false`.
- **`file-b-start.test.ts`:**
  - ROL-20: the starter gives up their own role during their own start. The revocation waits for the role lock, the start commits, the next call is refused (403 at the challenge and at the route) and writes nothing.
  - ROL-28: an `order_staff` member whose token the grant made restricted gives up their own role while a start holds the role lock: the revocation waits, then succeeds.
  - STP-08: the order of a File B start, taken from spies on the real calls: challenge row, `users` row, TOTP step, shared role lock, batch/version/orders, separation of duties, live rows, carrier rows, audit last, with no audit record before the step-up.
- **`resolution.test.ts`:**
  - ROL-20: the only independent resolver gives up their role during a resolution. The revocation waits and the resolution commits. The next call is refused, and the other row stays `MANUAL_RECONCILIATION` with its request OPEN.
  - ROL-28: a `shop_manager` with the enrolment (restricted) token gives up the resolver role while a resolution holds the role lock: the revocation waits, then succeeds.
- **`step-up.test.ts` (STP-08):** 20 runs each of a step-up concurrent with a login (two codes), a refresh, an enrolment attempt of the same user, and a wrong code (commit-then-refuse) concurrent with a login. No deadlock, no 5xx, outcomes as expected, the committed failure record counted.
- **TEST_STRATEGY:** ROL-20 and ROL-28 are ✅; STP-08 is "Partly executed". The gate is 50 ✅ and 21 open of 71.

## Evidence figures (local run, sampled; they vary between runs)
- A lock wait was seen in 19, 9, 0 and 19 of the 20 runs of login × step-up, refresh × step-up, enrolment × step-up and wrong code × login.

## Limits stated
- The forced cases use the same hook as ONE-29 and ONE-34 (the real call held after it took the shared role lock, the wait shown in `pg_locks`): no sleeps.
- STP-08 stays partial. The order is shown by the first reach of each step in the File B start only, not for `ResolveCarrierOutcome` and not for `tenant_members`, the policy head or the audit lock itself. A first enrolment cannot run with a privileged action, so the enrolment case is an attempt by an enrolled user, which is refused before any contention (0 lock waits). "No lock upgrade" has no proof beyond ONE-34.
- A `shop_manager` cannot get a "restricted" token by granting a role later: the base role is privileged, so the login itself returns the enrolment token. The test uses that token. For the File B start, `order_staff` is not privileged, so the grant makes the token restricted.

## Local CI
- `npm run ci`: exit 0 (db 283/283, API 810 passed with 6 skipped over 82 files, web 6/6). The review fixes below were made after it, so CI is re-run before the PR (counts below if different).

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - MEDIUM 1 (fixed): the "no eligible resolver" clause of the resolution ROL-20 was vacuous. The test now asserts the resolver is the only holder of the role in the shop before, and that nobody holds it after.
  - MEDIUM 2 (not changed, stated): the wait is shown as "some backend blocked by the action's pid", not filtered to the advisory role lock. The revoker is the only other actor in each test and takes the exclusive role lock first; the shared helper also serves ONE-48 (row locks), so it was not narrowed.
  - LOW 3 (stated): the File B ROL-28 token is restricted by live state (privileged without TOTP), not by an mfa_enroll scope; the resolution variant uses the real enrolment token.
  - LOW 4 (fixed in part): the enrolment case now asserts 409 exactly. The new series still have no overlap guard (enrolment shows 0 waits, as stated).
  - LOW 5-7 (stated): the spy restore assigns the original back; the order test checks the global call order, not one transaction; hold helpers rely on the finally blocks.
