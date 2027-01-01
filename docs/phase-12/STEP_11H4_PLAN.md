# Phase 12 — 11.H.4: queue routes and the connection budget (step plan)

**Status:** decided on 2026-12-23 by the coordinating session: option (a) for D-1 to D-8. It read the plan against ADR-022 and the code. Code was read at `8d4edea`; BullMQ is 6.7.6 and pg-pool 3.14.0. What was built, and what differs from this plan: [Task Record](../tasks/2026-12-23-phase-12-11h4-routing.md).

**Since 2026-12-31 there are 43 topics:** `order.change_requested`, `order.change_decided` and `order.change_ended` came with 11.E and go to `events`, which has 36 of them. This plan still counts 40 and 33.

**Governing text:** [ADR-022](../ARCHITECTURE_DECISION_RECORDS/ADR-022-worker-operations.md) (accepted 2026-12-22): WO-3 points 2 and 3, WO-0, §4 row 11.H.4, WR-1 to WR-4, tests WRK-10 to 13. WO-3 point 1 (one connection per job) and WRK-09 were built in 11.H.1.

**In scope**
1. A complete route table, checked when the worker starts.
2. The number of jobs at once per queue, and a connection budget, also checked at the start.
3. `WORKER_DATABASE_POOL_MAX`, the pool size of the worker only (default 14).

**Out of scope:** any deploy, timer or host; a limit per carrier account; separate worker processes; `infra/`. No migration, no OpenAPI change, and no change to a handler or a carrier use case (WO-0 point 5).

**Depends on:** `phase-12/11h3-schedules`. This is the last step of 11.H.

---

## 1. Today's behaviour

| Subject | Fact | Code |
|---|---|---|
| Routes | None is configured, so all 40 topics go to `events`, silently, a topic without a handler included | `queueForTopic` in `bullmq.ts`; `worker.ts` |
| Queues | Ten names; one BullMQ worker per queue, each with the full handler table and five jobs at once | `QUEUES`; `startEventWorker` |
| No handler | The job fails five times in about 30 seconds and is dead | `bullmq.ts` |
| Pool | 10 connections, fixed, for the API, the worker and every command. No limit on waiting for one | `db.ts` |
| Replay | `queue:replay` never publishes. It sets the row to `pending`, and the relay publishes it | `use-cases.ts`; `0059` |

---

## 2. The route table

**Where:** a new file `apps/api/src/worker-queues.ts`, beside `worker-handlers.ts`. Both name topics of every module, so neither belongs inside one module. It holds:
- `TOPIC_ROUTES`: each of the 40 topics with its queue. The 33 topics of `events` are written out too.
- `JOBS_AT_ONCE`: a number for each of the ten queues.
- `checkRoutes(handlers, routes)` and `checkBudget(routes, atOnce, poolMax)`: pure functions that throw.
- `startQueueWorkers(...)`: starts one worker per queue with the full handler table and its number. `worker.ts` and the tests use the same function.

| Queue | Topics | At once |
|---|---|---|
| `events` | the other 33 | 5 |
| `carrier-submit` | `carrier.submit_item` | 2 |
| `reconciliation` | `carrier.lookups_due` only | 1 |
| `excel` | `export.version_generated` | 1 |
| `tracking` | `tracking.poll` | 1 |
| `followup` | `followup.tick` | 1 |
| `retention` | `privacy.retention`, `audit.anchor` | 1 |
| `consolidation`, `ai`, `notifications` | none yet | 1 each, outside the budget (D-4) |

### 2.1 What refuses the start

| Mistake | Result |
|---|---|
| A handler without a route | refused; the message names the topic |
| A route without a handler | refused, the same way |
| A route to an unknown queue | refused; the message names topic and queue. The compiler catches it too, but the check does not rely on it |
| The budget does not fit the pool | refused; the message shows both numbers |

One call checks both right after the handlers are built, so that neither can be left out alone. It comes before any queue worker, the relay or a timer starts. The process ends with exit code 1. **Inline mode makes the same checks** (D-5), so a developer without Redis sees the mistake as well.

### 2.2 The relay and the replay use one table
- `BullmqDispatcher` gets the route lookup as a required argument. The silent default to `events` is removed.
- **A topic without a route is refused before anything reaches Redis.** This can only happen while two versions run side by side and the older relay takes a topic it does not know. The event goes back to `pending` with the code `NO_ROUTE` and one `relay.error` line. It gets eight tries over about seven minutes, so a newer worker can take it. Today it would be dead after about 30 seconds.
- **`queue:replay` needs no table.** The replayed event is published by the relay, with the route that is valid at that moment.

---

## 3. The connection budget

**Rule:** the sum of `JOBS_AT_ONCE` over the queues that have at least one topic, plus 2, must not exceed the pool. Now: 5 + 2 + 1 + 1 + 1 + 1 + 1 = 12, plus 2 = 14. The sum is computed from the two tables, so a later route to `ai` is counted without another change.

**The setting `WORKER_DATABASE_POOL_MAX`:** name and shape work.
- A whole number from 1 to 100, default 14. Empty, text, 0 or 140 is refused. The upper limit is PostgreSQL's own default for all connections.
- It is part of the shared configuration. So a value that is not a number in range also stops the API and the commands, as every other invalid setting does. A valid number that is too small, such as 13, stops only the worker.
- Only `worker.ts` passes it on. `AppModule.register` gets an optional pool size, and `Db` uses 10 without one. The API and the commands therefore keep 10.
- **The founder can add both lines now.** DOC-01 fails only for a setting that is missing in the example file, not for an extra one, and the configuration ignores unknown names:

```
CARRIER_LOOKUP_SCHEDULE=off
WORKER_DATABASE_POOL_MAX=14
```

**The database server.** Pools open connections only when needed; this is the maximum: `10 × API processes + 14 × workers + commands`. A rolling deploy doubles it for a short time. Staging has one of each: 24, or 48 during a deploy, against PostgreSQL's default of 100 (`infra/staging` sets no other value). The formula goes into the runbook, for the day when more processes run.

---

## 4. Are two spare connections enough?

**Yes.** Two are enough for the worker never to stop. They are not enough for nobody ever to wait.

| Who | Connections at once | How often |
|---|---|---|
| Jobs on routed queues, with the update that completes the row | up to 12, one each | always |
| Relay: claim, return a failed publish, mark a dead job | 1, one after the other | every second |
| Health report (11.H.2b) | 1, one statement | once a minute |
| Lookup schedule (11.H.3), when on | 1, limited to 8 seconds once it has its connection | every 10 seconds |
| Listener that marks a job dead | 1 per job that has just failed for good; the job has already given its place to the next one | rare, in bursts |

At a full load, 15 are wanted, or more in a burst of dead jobs, and there are 14.

**Why waiting is safe.** Nobody holds one connection while waiting for a second: WRK-28 runs all 40 handlers on a pool of one, and the four others use one short transaction each. So every connection comes back, and pg-pool serves the queue in order. A shortage costs time and can never block for good, which is what F-4 was about.

**What a wait costs**
- **Relay:** events are published a little later.
- **Health report:** a late line; no wrong count.
- **Schedule:** the 8 seconds start only after the connection is there. Its turns are skipped meanwhile, and `SCHEDULE_STUCK` appears after about a minute. A slot is 30 seconds and the D2 timer runs beside it.
- **Longest holder:** `export.version_generated` builds its files inside one transaction, with a target of 60 seconds for 2,000 orders. Only one runs at a time.

I recommend keeping 2, as the ADR says (D-3). WRK-35 tests it with every job slot taken.

---

## 5. The way back (WR-4)

**Going back means deploying the code from before this step.** The table is code and has no switch (D-2). Every worker listens on all ten queues, so jobs in the routed queues are finished by the older version too.

### 5.1 When an event can run twice
A job id is unique only within one queue. An event gets a second job only if **all** of this is true:
1. its job in the old queue has not finished ten minutes after it was published (the lease);
2. its route has changed since;
3. the relay publishes it again.

So a backlog older than ten minutes is the danger, not the change itself. An event published just before the change is finished from the old queue as usual.

### 5.2 Procedure, for the runbook
1. Choose a quiet moment. In `worker.health`, `stuckEvents` and `reclaimedEvents` are 0.
2. **Check that the queues are empty,** with the admin connection:

   ```sql
   SELECT topic, count(*), min(created_at) FROM outbox_events WHERE status = 'processing' GROUP BY 1;
   ```

   Every job that is waiting, running or between two tries has a row in `processing`, so no row means that no queue holds open work. Redis need not be asked. New events may arrive during the change; they are finished within the lease (5.1).
3. Deploy. Check the start-up line and the `queue` field of the job lines.

**Do not go back further than 11.H.1 while routed jobs exist.** Older versions take two connections per job, and jobs on several queues could then block each other for good (F-4).

### 5.3 What happens to what is left in Redis

| Left behind | What happens |
|---|---|
| Waiting or running job in a routed queue | Finished there, also by the older version |
| Dead event: failed job and its copy, under the old queue name | Stay in Redis. Nothing reads them, and `queue:dead` lists the event from PostgreSQL |
| Replay of that event | Works. The row gets a new replay number, so the job id is new (`<event id>-r1`), and the relay uses the current route |
| Job that failed for good, but whose row stayed `processing` (F-9) | The relay looks for the failed job only in the current queue and does not find it there. The event gets a new job with all its attempts, and does not stay stuck |
| Old job and new job of one event, both with the same replay number | Both run. If the old one fails for good first, the row is `dead` although the new one then succeeds: a false dead event. Replaying it is safe, because handlers accept repeats |

---

## 6. A doubled `carrier.submit_item`

**There is never a second carrier order.** The first job commits the row as `REQUESTING`, with a lease of two minutes, before it calls the carrier. The second sees it, gets `IN_PROGRESS` and tries again later. If both insert at the same moment, the unique key of the export item refuses the second insert (`23505`), and that job tries again as well. After the first has finished, it finds the item done.

**Found while reading (a follow-up, not part of this step).** Both jobs count tries on the same item, and the limit is five. If the carrier needs longer than about 14 seconds, the second job reaches its fifth try while the first is still waiting. It then closes the item as `IN_PROGRESS` and the round as `PARTIALLY_SUBMITTED`. The first job stores the waybill, but the version stays `PARTIALLY_SUBMITTED`, and "Retry failed" answers `NOTHING_TO_DISPATCH`. No order is lost or doubled; the status is wrong until a person looks. The repair would change a carrier use case, which WO-0 point 5 excludes here. The procedure in 5.2 avoids the doubling, and WRK-13 covers the normal case. **Repaired separately (SHP-05, branch `fix/late-carrier-answer`):** the late waybill completes the version. This comes from reading only and was not reproduced.

---

## 7. Decisions

### For the coordinating session (all decided as (a) on 2026-12-23)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D-1 | Form of the table | (a) topic → queue, and a second table queue → number; (b) one table by queue with its topics | **(a)**. It has the form of `TOPIC_PERMISSIONS`, and a topic cannot appear twice |
| D-2 | A switch that turns routing off | (a) none, go back by deploying the older code; (b) a setting | **(a)**. The ADR names no switch. A setting would be a third line for the founder, and two workers could differ. The cost: the way back takes a deploy |
| D-3 | Spare connections | (a) 2; (b) 3, pool 15 | **(a)**. See §4; (b) departs from the ADR's numbers |
| D-4 | Jobs at once on the three queues without a topic | (a) 1 each; (b) 5 each, as today | **(a)**. Nothing was ever sent to them, and stray jobs then take less from the others |
| D-5 | Checks in inline mode | (a) the same; (b) none | **(a)** |
| D-6 | A topic without a route, at the relay | (a) back to `pending` with `NO_ROUTE`; (b) to `events` as today | **(a)**. The ADR allows no silent default |
| D-7 | Proof that the real process refuses | (a) one CI smoke line: the built worker with a pool of 13 and made-up keys, created during the run; (b) unit tests only | **(a)**. A unit test does not show that `worker.ts` calls the check |
| D-8 | Pull requests | (a) one; (b) budget first, then routes | **(a)**. The budget has no use without the routes |

### For the founder
**No decision is open.** The numbers, the pool size and the order were accepted with ADR-022. Two things to know:
- the two lines of §3 can be added to the example environment file at once;
- the setting for the pool exists, but routing itself has no switch (D-2). It takes effect with the first deploy of this code, which needs the founder's own yes like every deploy.

**Nothing here departs from the ADR's text.** "Set every route back to `events`" is read as deploying the older code.

---

## 8. Tests
Written first. Where they run: **no database** here; **database** in the main checkout; **Redis** on CI only.

| ID | Where | What is checked | How |
|---|---|---|---|
| WRK-10 | no database | The budget: 14 fits, 13 is refused; a route to a queue without topics is counted. The setting: default 14; empty, text, 0, 1.5 and 101 are refused. `Db` uses the size it is given, and 10 without one | The functions, and a pool that is never connected |
| | database | The application gives the size to `Db`; without it the pool has 10 | Two applications of the test harness |
| | no database | The worker process itself refuses, with and without Redis, and has started nothing (D-7, changed: see below) | Its start function, with a pool of 13 and with a handler without a route |
| WRK-11 | no database | The table and the real handlers name the same 40 topics; the seven routes of the ADR. Refused: a missing route, a route without a handler, an unknown queue | The real handler table, then changed copies |
| | database | The relay meets a topic without a route: `pending`, `NO_ROUTE`, one clean line, and no contact with Redis | A dispatcher whose Redis address does not exist |
| WRK-12 | **Redis** | `carrier.lookups_due` sent to `excel` on purpose: the UNKNOWN row is looked up | `startQueueWorkers` with the real handlers, a simulated carrier with a lost answer |
| | **Redis** | `events` full of jobs that wait: a lookup on its own queue still finishes. **Control:** routed to `events`, it does not finish until they are released | Ten waiting jobs on the five places |
| WRK-13 | **Redis** | One `carrier.submit_item` event in two queues at once: one `createOrder`, the dispatch ended once, the version `SUBMITTED`, the event `done` | The first call waits at the carrier until the second job has had `IN_PROGRESS` |
| | database | The same two runs of the handler, without a queue | As above, so that the carrier rule is also proven without Redis |
| WRK-34 (new) | **Redis** | After a route change: a job in the old queue is finished; a dead event is replayed through the new queue; a failed job in the old queue does not leave its row stuck (5.3) | Two dispatchers with different routes |
| WRK-35 (new) | database | With 12 connections held by jobs, the relay, the health report, the schedule and five dead jobs all finish on the two that are left. **Control:** with 14 held they wait, and finish after the release | Open transactions on a pool of 14 |

- **D-7 was changed while building.** The rule CIH-01 allows no database URL in the CI workflow, and the smoke line needs one. The coordinating session had asked for a test or the smoke line, so a test runs the start function of the worker instead.
- **Changed:** `queue.test.ts` passes a route lookup to its dispatchers. The QUE rows stay as they are.
- **Runs:** the coordinating session runs the database rows; the Redis rows run for the first time when a pull request exists.
- **Deliberate faults for the review:** give a missing route the default `events`; leave the spare two out; count queues without topics; give one queue a shortened handler table; pass the pool size to every process; remove the call of a check from `worker.ts`.

---

## 9. Files expected to change
- **New:** `worker-queues.ts`; `worker-run.ts` (the body of `worker.ts`, so that a test can start it); tests for the rows without Redis.
- **Changed:** `worker.ts`, `bullmq.ts`, `config.ts`, `db.ts`, `app.module.ts`, `queue.test.ts`, `vitest.nodb.config.ts`.
- **By a person:** the example environment file. The guard hook lets no agent touch it, and DOC-01 fails until both lines are there.
- **Documents:** `DEPLOYMENT_AND_OPERATIONS` (§4, the procedure of 5.2, the formula of §3, runbook 4), `EVENT_CATALOG` §6, `SYSTEM_ARCHITECTURE` §7, `INTEGRATION_SPECIFICATION`, `TEST_STRATEGY`, `PROJECT_STATUS` and a Task Record.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| A wrong route stops lookups (WR-1) | Every worker has the full handler table; the D2 timer uses no queue; WRK-12 |
| Up to 12 jobs at once instead of 5 make the known lock cycles likelier (WR-3) | `events` stays at 5. A deadlock shows as `40P01` in the job lines and is retried |
| The numbers are estimates; no load test runs through BullMQ | As the ADR says. They are constants, and the start-up check holds after a change |
| All queues share one process. Building a large Excel file can delay the others, and a job whose lock is not renewed for 30 seconds is taken as stalled | Not new, and not measured. `job.stalled` lines show it; separate processes are the ADR's later step |
| A long backlog of events still delays a lookup before it reaches its queue | Stated in the ADR; the D2 timer is not affected |
| More workers later use up the server's connections | The formula in the runbook (§3) |

---

## 11. Follow-ups, not in this step
1. **Repaired separately as SHP-05**, branch `fix/late-carrier-answer`; the text below is the state when this plan was written. The doubled submission of §6: a small plan of its own by the coordinating session, because it changes a carrier use case. It can also happen without a route change, when BullMQ takes a running job as stalled. **Likely repair:** `completeIfAllSucceeded`, which the scheduled lookup already calls to turn a `PARTIALLY_SUBMITTED` version into `SUBMITTED` once every approved item has a waybill; the job that stores the late waybill would call it too.
2. Measuring the numbers with a load test through BullMQ.
3. A limit per carrier account, before a real carrier is connected.
