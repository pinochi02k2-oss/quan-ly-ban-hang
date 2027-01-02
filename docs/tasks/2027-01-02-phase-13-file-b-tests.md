# Task Record: the File B tests that were missing

Date: 2027-01-02. Branch: `phase-13/file-b-tests`, on top of `phase-13/file-b-gaps`. Tests and documents only: no code of the system, no migration, no route. File B stays switched off (R-13), and so does every schedule.

Decision: step 13.F of Phase 13, which the founder approved on 2027-01-01. Plan: [STEP_13F_PLAN](../phase-13/STEP_13F_PLAN.md) §4. The rows are in [TEST_STRATEGY](../TEST_STRATEGY.md) §2.6.

## Why
Before R-13 can be decided, every row of the catalog about File B has to be tested, or has to say why it cannot happen. On 2027-01-01, 18 of the rows that this branch is about had no test and 17 were tested in part. The rows about COD exceptions and the warning (ONE-60 … ONE-63, ONE-72) come with the code they test.

## What is tested now
1. **Who may start a File B** (`file-b-history.test.ts`, new): the creator of the version, and whoever decided on any version of the batch, also an early, rejected or undone one. Reading is no decision, and another batch does not count. Through the route, with R-13 on in the test only.
2. **What a start waits for** (`file-b-start.test.ts`): a payment waits for it, and it waits for a change of an order and is then refused.
3. **Rows that wait for a result** (`file-b-import.test.ts`): nothing moves them by itself; two files at once; a file against a new version; a completion against a grant and a revocation of the authorization.
4. **Sendings and lookups by API** (`submission.test.ts`, `lookup-schedule.test.ts`): what is no evidence of absence, one client order code for each item, the lease of a dead worker, a lookup that ends while the round does.
5. **The way over to File B** (`submission-channel`, `one-live-submission`, `migration-0042`): the old import claims no step-up, an order is not sent twice by two ways, no migration changed what a member may do.
6. **Operators and shops** (`import-operator-block`, `dedicated-roles`): neither carrier permission can be given to an operator, and no role passes from one shop to another.

Where two things happen at the same time, the test forces the order and shows that the second waits. It does not repeat until it happens.

## Rows that cannot happen
- **ONE-37** (a starter with the resolver role too): the database lets a member hold one dedicated role at most.
- **ONE-55**, second half: LSC sends no request identifier beside the client order code.
- **ONE-57**: no adapter declares an error that may be sent again at once. The row stays partly executed until one does (RT-1).
- **ONE-73**, STALE and SUPERSEDED: the database refuses both for a version whose sending has begun.

## Found on the way
- **An operator saw the import form** when the shop had delegated `shipments.dispatch`, and the API refused every import. Corrected in `phase-13/file-b-gaps` (OPR-05).

## Tests actually executed
- To be entered from the CI run of this branch.
- Local: types, lint. The worktree has no PostgreSQL, so no database test ran there.

## Review
- To be entered.
