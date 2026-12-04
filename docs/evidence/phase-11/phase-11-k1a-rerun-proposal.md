# Proposal — make the K1a record complete, then run K1a again

**Status: PROPOSAL, nothing approved.** Written 2026-11-29 by the coding agent. No code was edited and nothing was run.

## 1. Why

By the founder's decision of 2026-11-29, a query only inferred from the tested commit does not meet "with the query used" (PRE-RUN section 5.1.2). K1a of the main run is `NO R RESULT` (`phase-11-r-main-58a4d8a/CORRECTIONS.md`, C8). `TEST_STRATEGY.md` section 6 allows a repeat once the collection of evidence is fixed; decision 73 requires the founder's approval for it.

**Aim:** each of L1, L2 and L3 carries in the log its query, its connection and its moment, and the log shows the order its timing condition needs. **No criterion of section 5.1.2 changes**, and no test classifies a run.

## 2. Proposed edit — one file: `apps/api/test/concurrency/k1a.repro.ts`

### 2.1 The readings (query and connection)

- The Q-RESULT text becomes one constant. The same constant is what is sent and what is printed. The text of the query does not change.
- One client is checked out of the **admin pool** before the reading "before S", used for all four readings (before S, L1, L2, L3) and released in `finally`. It stays a connection that is none of A's, B's or S's.
- **Q-CONN (new query)**, on that client, before each reading:
  `SELECT pg_backend_pid() AS pid, current_user AS "user", current_database() AS database, current_setting('application_name') AS application_name`
- Each reading records: `link`, `sql`, `params` (tenant id, export item id), `connection` (`pool: 'admin'` and the Q-CONN row), `sentAt`, `returnedAt`, `rows`.
- No connection string, password or other secret is printed.

### 2.2 The order (timing conditions)

A single list of marks `{ seq, event, at }`, written by the one test process in the order things happen:

| Mark | Shows |
|---|---|
| S holds its row; A started; P1 observed | set-up and P1 |
| P2 update returned | P2 |
| L1 sent; L1 returned; **then** B started | L1 is before B |
| B ended; **then** L2 sent; L2 returned | L2 is after B |
| K1a-P3 sent; returned | A still waits on S after L2 |
| S `ROLLBACK` issued (only after the K1a-P3 mark) | S was not rolled back at L2 |
| S `ROLLBACK` returned; A ended | P4 |
| Q-POOL sent; returned; **then** L3 sent; returned | L3 is after P4 and Q-POOL |

- "A ended" is written where the test already sets `aEnded`.
- "`ROLLBACK` returned" is written when `rollbackAndClose()` returns, so it also covers closing S's connection. The shared helper `support/concurrency.ts` is not changed.
- The times are those of the test process. They show the order in which the test sent and received; they are not server commit times, and the report must say so.

### 2.3 Business state on its own line (closes the O3 deviation for this run)

The state before S opens and the state after are also printed on their own lines. **Optional:** it is not needed for the K1a classification; without it the new run repeats deviation C3.

### 2.4 Not changed

Application code, schema, migrations, `packages/db`, other scenarios, the helper, synchronisation points, assertions, the one approved lease `UPDATE`, Q-RESULT's columns and filters.

## 3. Changes to the run definition (a new PRE-RUN for K1a)

The approved `PRE-RUN.md` stays as it is. A new, K1a-only PRE-RUN would copy its criteria unchanged and add:

| Item | Proposal |
|---|---|
| Role of Q-CONN | **required** result evidence: if it fails, the link has no recorded connection; in a run otherwise valid, `NO R RESULT` (the rule of decision 64, item (2)) |
| Checking out the client fails | harness failure: `INVALID RUN` (decision 60) |
| Version under test | the new commit, blob and tree hashes; `apps/api/src` and `packages/db` must equal those of `58a4d8a` |
| Environment | PostgreSQL 16.16 binaries and settings as in the main run |
| Wrapper | a new `run.sh` that runs `k1a` only, into a new directory, and refuses an existing log |
| Records | decision rows for today's ruling, this edit and the run; the shake-down count |

## 4. Steps, each needing its own approval

| Step | Content | Runs anything? |
|---|---|---|
| 1 | Edit the file; `typecheck` and `eslint`; local commit, no push | no test |
| 2 | One shake-down of K1a, declared beforehand as not evidence | yes |
| 3 | Fill the new PRE-RUN and wrapper (`--check` only) | no |
| 4 | One main run of K1a, classified by hand | yes |

Step 2 is recommended: the edited test would otherwise be executed for the first time in the run that counts. If the code changes after step 2, say so before step 4.

## 5. Acceptance criteria for step 1

- Only `k1a.repro.ts` differs from `58a4d8a`.
- `typecheck` and `eslint` pass.
- Each reading object has all seven fields of section 2.1; every mark of section 2.2 is written.
- Nothing in the file labels a run or compares L1, L2 and L3.

## 6. Risks and limits

- The new run may again give `NO R RESULT` or `INVALID RUN`; it is not repeated without approval.
- The K1a result would come from a different commit than the K4–K6 results; only a test file differs, which the tree hashes must show.
- Holding one client leaves three of the admin pool's four connections for the rest of the test. The sequence is largely serial, so no shortage is expected (**INFERRED**, not run).
- The attribution of X to B and of Y to A stays `INFERRED`.
- The old log and the `NO R RESULT` of the main run stay on record; the new run does not replace them.

## 7. Founder decisions needed

1. Approve section 2 (and whether 2.3 is included)?
2. Approve the role given to Q-CONN in section 3?
3. Approve step 1 only, now?

Not covered by this proposal: K6b's remedy, point f, the second shake-down record, acceptance of any evidence, ADR-016, C tests, Phase 11, push.
