# Task Record: Phase 12 — 11.H.2b, replay from PostgreSQL and health report

Date: 2026-12-23. Branch: `phase-12/11h2b-replay-health`, cut from `4fb05f5` (11.H.2a). Plan: [STEP_11H2_PLAN.md](../phase-12/STEP_11H2_PLAN.md) §4 to §8, D-1 to D-10 approved on 2026-12-22. Governing text: ADR-022 WO-1 and WO-5. The R-13 switch stays off, no schedule is switched on, and nothing is deployed.

## What was built
- **Migration `0059`:** `outbox_events.replay_count`, an index on dead events, and four functions: `outbox_replay`, `outbox_dead` with the replay number, `replay_operator_access`, `worker_health`. The older functions stay.
- **Replay** (`modules/worker-operations`): one transaction reads the event, checks the actor, sets the row back to `pending` and writes the audit record. No Redis is needed. `topic-permissions.ts` names the permission of each of the 40 topics.
- **Actor's rights** (`ResolveActorRights` in the identity module): the rules of the API for a member and for an operator.
- **Job id** `<event id>-r<number>` after a replay.
- **F-9, second part:** when the relay publishes an event again and its current job has failed for good, it marks the row dead.
- **Stored errors** start with `[Class:CODE] `, which the list reads.
- **Health report:** `worker.health` once a minute from the worker, and at the end of each `carrier:lookups` run.
- **Commands:** `queue:replay` with `--tenant` instead of `--queue`; new `queue:dead`; no command prints a raw error.
- **Removed:** `dead-letters.ts` and `OutboxStore.reopen`.
- No carrier use case, route or OpenAPI change. `pg-outbox.ts` is as 11.H.2a left it.

## Different from the plan
- Built before 11.H.2a was merged (coordinating session, 2026-12-22).
- `oldestWaitingSeconds` as already corrected in plan §4.6.
- Added after the review: the two commands do not load the shop's data keys (`TransactionRunner.inTenantWithoutKeys`), and `queue:dead` refuses an unknown shop with `SHOP_NOT_FOUND`.

## Limits
- **A replayed event that keeps failing to publish looks young.** `oldestWaitingSeconds` counts a replayed event from the time it is next due, and every failed publish moves that time ahead. Accepted by the coordinating session on 2026-12-22. `relay.error` lines still show it.
- Two workers print two health lines with the same counts. No alert reads them.
- `--actor` is a statement by whoever runs the command, not a login.
- An event may stay `processing` for up to a day when Redis accepted its job but the answer was lost (plan §10.1); not fixed here. It shows in `reclaimedEvents`.
- A replay does not reset the tries a dispatch item counts itself (plan §9).

## Tests actually executed
In this worktree (no PostgreSQL, no Redis):
- No-database suite: 22 files, 277 tests passed. Documentation tests: 4 passed. `tsc` (app and tests), `eslint`, the architecture check and `openapi:check` passed.
- The commands' usage and configuration refusals were tried by hand (exit 2 and 1).
- The new tests were written before the code, but were not run before it. The older tests whose expectations change (stored error text, migration list) failed first, as expected.

**Not run in this worktree:** `worker-operations.test.ts`, `migration-0059.test.ts`, `migration-0058.test.ts`, `migration-0042.test.ts`, `outbox.test.ts`, `function-privileges.test.ts` (PostgreSQL) and `queue.test.ts` (Redis).

By the coordinating session, 2026-12-23:
- **CI run #614** on `1a8153f`: all five jobs green, with PostgreSQL and Redis.
- **After 11.H.2a, `main` and PR #142 were merged in** (main checkout, disposable PostgreSQL 16.16): full API suite 1087 passed, 0 failed, 16 skipped (no Redis here).
- **43 deliberate faults,** one at a time, each kept in memory only: in the SQL functions, the replay, the actor's rights, the list, the health report, the relay's F-9 part and the commands. 40 were noticed at once. Three were not, although the code was right:
  - `replay_operator_access` answering for any user, not only for the transaction's own;
  - a member of a suspended shop allowed to replay;
  - the list of dead events without its limit.

  WRK-21 and WRK-25 now cover all three, and notice each fault.
- **Not broken on purpose:** the parts that need a real Redis (QUE-02 and WRK-27 on BullMQ). WRK-27 with a stub queue was.

## Review
A read-only review by a subagent (Sonnet) traced the database and Redis tests by hand and found no error in the migration. Its findings, all worked in:
1. WRK-20 did not cover a Redis that lost its data; QUE-02 now empties both queues before the second replay.
2. A mistyped shop id would have ended in a foreign-key error of the key ring, and listing could have created a missing data key; see "Different from the plan".
3. WRK-27 on Redis covered a waiting replayed job only; it now also covers one that runs past its lease.
4. This section and the one above were still empty.

The coordinating session then read the migration, the code, the tests and the docs, and found no defect in them. It found the three missing test cases named above.
