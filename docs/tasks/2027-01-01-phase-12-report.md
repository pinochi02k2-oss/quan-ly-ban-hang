# Task Record — Phase 12 completion report

## Plan
The Phase 12 plan asks for a report in the format of the Phase 11 one, for the founder's acceptance (§5, point 7). It is the last item of that plan that an agent can do. No code of the product, no migration, no ADR. One test file of PR #154 was repaired on the way (below).

It is written on top of PR #154 (`phase-12/11h4-routing` at `dd4688b`), because that PR belongs to the phase and changes the same lines of `PROJECT_STATUS.md` and `HANDOFF.md`. So this change is merged after PR #154, or together with it.

## Method
- **Merges and dates:** `git log --merges --first-parent origin/main`. Which PRs came with which merge: the commits of each merge, compared with `HANDOFF.md`.
- **Gate:** a script read the status of each row of SOD, CV, CNF, LCK, CHG, RVW, ROL, SIMC, WRK, LOR and of the 71 rows of TRN-06 in `TEST_STRATEGY.md`, on `main` and on this branch.
- **Test numbers:** from the Task Records. The state with PR #154 was run for that PR on 2026-12-31.
- **CI:** the list of the runs on `main`, the pages of the runs #613, #624, #690, #691 and #692, and the logs of the first four.
- **Lines of code:** `git diff --numstat 5c048cc origin/main`, without the two generated files.

## What changed
- New: `docs/phase-12/PHASE_12_REPORT.md`, and this record.
- `PROJECT_STATUS.md` and `HANDOFF.md` point to the report.
- On the branch of PR #154, as a commit of its own: `apps/api/test/migration-0069.test.ts` removes its database with the shared helper `support/drop-database.ts`.

## Found while writing
- **Two runs on `main` were red on 2026-12-23** (#613 after PR #137, #624 after PR #144), and nobody noticed. The logs show why: all tests passed (1,061 and 1,103), and one error came on top, `terminating connection due to administrator command` (`57P01`), while `outbox.test.ts` ran. This is the clean-up fault that PR #166 repaired on 2026-12-26.
- **One test file still had the old clean-up:** `migration-0069.test.ts` of PR #154, written before the repair on a branch of its own. Now every test file uses the shared helper.
- **The exception in `.trivyignore` ends on 2027-01-21.** From that day on the job `images` fails until the base images are renewed. PR #174, a change of its own, does that.
- **The eight open rows of the gate** all belong to step I2 of 11.I. The plan allows no code for it in this phase, so the gate cannot be met to the letter. The report asks the founder about it (question 3).
- QUE-05 has its three green runs in a row (D6 of `FOUNDER_DECISIONS_NON_CODE.md`): the last six runs on `main` are green.

## Tests actually executed
On disposable PostgreSQL 16.16, on the development machine:
- the eight test files that read documents: 118 passed, 1 failed. It is DOC-01, the known failure of PR #154;
- `docs.test.ts` once more on the final text: 3 passed, DOC-01 failed;
- `migration-0069.test.ts` after its change: 1 passed. Types and lint of that file: no errors;
- every link of the report leads to a file that exists.

Nothing else ran: no code of the product changed.

## Review
A second agent (Sonnet, reading only) compared the report with the plan, the Task Records, `TEST_STRATEGY.md`, the runbook, the design of 11.I and the two ADRs. It had 21 points. 20 were worked in, those about facts after a look at their source. The most important ones:
- Question 4 (the design of 11.I) did not say what a yes means. Now its eight main effects stand there.
- "Two things are missing" left out the eight open rows of the gate.
- "It switches nothing on" (PR #154) was too much: the new queues and the 14 connections of the worker apply from the first deployment on.
- Two known kinds of rare deadlock were missing, and so were the COD statement after a change on a portal, a parcel that moves after the refund, and the restore that brings an erased buyer back.

Not taken over: the day when somebody last looked at the AWS account. It is 2026-12-25, seen by the session that wrote this; `HANDOFF.md` only has the day before.
