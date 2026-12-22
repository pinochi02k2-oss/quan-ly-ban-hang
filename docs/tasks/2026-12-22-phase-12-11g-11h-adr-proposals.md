# Task Record — Phase 12: ADR proposals for 11.G and 11.H

## Plan
On 2026-12-22 the coordinating session asked for the two ADR proposals that Phase 12 needs before the code of 11.G and 11.H (answer Q4 of `docs/phase-12/PHASE_12_PLAN_PROPOSAL.md`). Documentation only: no code, no migration, no edit to an accepted ADR. The founder decides on both.

## What changed
- New `docs/phase-12/ADR-016_11G_SIMULATED_CSV_PROPOSAL.md`: a proposed ADR-016 §3.9 (G-1 … G-6), test rows SIMC-01 … 08, three founder decisions.
- New `docs/phase-12/ADR_11H_WORKER_PROPOSAL.md`: a proposed ADR-022 (WO-0 … WO-5), risks, four build steps, test rows WRK-01 … 27, eight founder decisions.
- This Task Record.
- The test rows are inside the two proposals, because another session is editing `docs/TEST_STRATEGY.md`. That file, `PROJECT_STATUS.md`, the Phase 12 plan and `HANDOFF.md` are unchanged.

## Checked against the code
- The statements about today's behaviour were read in the code at `ae1ba6d`, and BullMQ's in the installed version 6.7.6.
- The numbers ADR-022, WO-, WRK- and SIMC- are not used elsewhere in the repository.
- Main findings:
  - **11.G:** imported comments are always stored as real, but every carrier gate reads the account's flag. The fault is a wrong label plus a gap in the production guard, not a way to send simulated orders to a carrier.
  - **11.H:** no job is logged; every topic shares one queue; each job holds two database connections; nothing is scheduled; a job that crashes its worker twice stays stuck; replay needs Redis and is audited last.

## Local CI
Documentation only; not run.

## Reviews
Sonnet, read-only, separate context, two rounds.
- **Round 1.** 11.G: "Ready". 11.H: "Not ready", with 3 HIGH, 10 MEDIUM and 9 LOW findings. The HIGH ones, all fixed:
  - the worker would have inserted scheduled events for every shop, which undoes founder decision D2; the work is now split between the worker (lookups only, shops with a due row) and the D2 host;
  - the health report could show zero while lookups kept failing; it now also counts long-uncertain rows, rows with no lookup time and expired REQUESTING rows;
  - replay checked membership only; the actor now needs the topic's permission, and operators follow ADR-005.
- **Round 2, on the revised text.** 11.G and 11.H: "Ready with fixes", with 1 HIGH, 2 MEDIUM and 5 LOW findings, all fixed:
  - HIGH: the first fix for stuck jobs could mark an event dead while its replay was still running. That part moved to 11.H.2, where the replay number exists, with test WRK-27;
  - MEDIUM: the remaining exposure of the lookup function is now stated; the risk table, test rows and migration cell now match the decision on database functions;
  - LOW: the two host commands are named, the trace field is marked as arriving in 11.H.2, the one-hour deferral is described exactly, the replay job id is given, and G-2 names `NODE_ENV`.
- The fixes of round 2 were not reviewed again.

## Limits
- No test was run and no fault was reproduced; the connection deadlock and the stuck job come from reading the code.
- Not verified: whether any library puts personal data in an error message; the exact number of tests that compare audit `data` (about 25 by text search).
- The queue sizes in WO-3 are starting values, not measurements.
- The post-E2E audit text is not in the repository, so "inline dead-letter replay" is an interpretation, stated in WO-5.

## Found outside the scope, not changed
- `docs/DEPLOYMENT_AND_OPERATIONS.md` §8.1 says that a new dispatch looks UNKNOWN rows up. It does not (`dispatch.ts:12–14`).
- `PHASE_12_PLAN_PROPOSAL.md` §1 says that `worker.ts` schedules several jobs per shop. It only has their handlers.
- No code deletes finished outbox rows. A clean-up rule is needed before schedules run for many shops.

## Acceptance (2026-12-22)
- The founder answered "Duyệt cả hai" in the coordinating session, which relayed it: 11.G (three questions) and 11.H (eight questions) as recommended. The accepted text is the one at `e207213`.
- Branch `docs/phase-12-adr-acceptance`, from `e207213` with `main` at `863599f` merged in:
  - ADR-016 gets §3.9, with G-1 … G-6 copied unchanged and the three answers. No other part of ADR-016 changed.
  - New `ADR-022-worker-operations.md`: sections 1 to 6 copied unchanged, a new status block, and the eight answers as section 7. The ADR index has its row.
  - Both proposals are marked accepted and point to the binding text.
  - `PROJECT_STATUS.md` records the acceptance and the merge of PR #126.
- A script compared the copied text with the version at `e207213`: identical.
- Local checks: the documentation tests (`test/docs.test.ts`), 4 of 4 passed. No code. This recording was not reviewed in a separate context.
