# PRE-RUN (DRAFT) — next R runs, K4–K6 and K1a

**Status: DRAFT. Stage 1 approved (decisions 67, 69). Stage 2 prepared (§1 filled), NOT approved: it authorises no R run and no push.**
Written 2026-11-29 by the coding agent; revised the same day on the founder's instruction (nine points, then a second round: K4a, the K1a flow, the PostgreSQL decision, §7 and K4d; then a third round: the wait-for graphs of §5.2; then the K5b lock order of §5.2 re-read; then the founder's classification criteria of §2.1; then the unverified advisory lock, the non-committing transaction and the K1a assertions; then the closing of points o and p; then K1a: K1a-P3, the row state as observation only, and commit verified by query; then points q and r, the advisory-lock wording, the classes of §5 and the renaming of the two P3 points; then the founder's refinements of q and r, the `pg_xact_status` investigation and the K1a evidence levels; then the founder's decisions on points s and t; then the founder's rule for supporting evidence that contradicts L1–L3; then the founder's X/Y fields, the condition for X to be a result of B, the L1–L3 query, the role of supporting evidence, the commit-evidence limit and the order of K1a classification; then the founder's rules on NULL and empty strings, metadata, the refinement by decision 46, K1a commit evidence, evidence wording, the advisory lock, tenant filters, row 43 and contradicting simulator evidence). Local, git-ignored. It changes no approval status of ADR-016, of any R evidence or of Phase 11. Then decision 53 (Q-POOL evidence for K1a L3). Then decision 54 (two-layer verification of `track_activities`). Then decision 55 (the strict rule for part (a) of decision 54). Then decisions 56 and 57 (when part (a) is checked; classification where Q-TA or Q-POOL gives no pass) and the wording corrections of the overall review. Then decisions 58–62 (relation of 57 to 50; the `PGOPTIONS` check; query failure against harness failure; a repeated Q-POOL; part (a) not met), the evidence labels, the K1a sequence table and the synchronisation of §7 and §9. Then the classification tables of §5.1.2 were synchronised with decisions 59–62, and the K1a sequence table (§6 count) and the K1a row of §8 were aligned. Then decisions 63–65 (failed queries: the L1–L3 readings, the roles of queries, `SERVER`, K6b, polling and the reading before S) with their synchronisation of §2.1, §5.1.2, §9 and §9.3, and four corrections of presentation. Then decision 66 (a server that is not PostgreSQL 16) and three clarifications of the query roles (the set-up row, the K1a list, the reading of S's PID). Then decisions 67–74 (two-stage approval, the PostgreSQL 16 binaries, stage 1, the download, P2 of K1a, the run parameters, points i and m). Then §1 was filled for stage 2 on the founder's instruction.
It does not replace `phase-11-r-rerun-f0bbd21/PRE-RUN.md`, which stays as the record of that series.

Definitions: `docs/TEST_STRATEGY.md` §6 is the single source. Where this draft and §6 differ, §6 wins.

## 0. Meaning of the labels used here

| Label | Meaning |
|---|---|
| VERIFIED (static) | Read from a file of the repository at commit `f0bbd21`. Nothing was executed |
| OBSERVED (old series) | Seen in a log of the series `phase-11-r-rerun-f0bbd21`, which is **not accepted** (server 19.0, inferred; see §1). Not evidence of any new run |
| VERIFIED (run) | A result actually obtained in a suitable run. **None exists today** |
| NOT RUN | Defined here but never executed |
| NOT VERIFIED | No check recorded in this draft establishes it |
| EXTERNAL SOURCE | Read from PostgreSQL documentation or source through a helper agent; nothing was run |
| INFERRED | Follows from data, code or PostgreSQL behaviour; not observed |
| MISSING | No evidence |

The series on `f0bbd21` is **internal, not accepted** evidence.

## 1. Version under test and environment (filled for stage 2; not approved)

| Item | Value now | To fill |
|---|---|---|
| Commit | `58a4d8a5dfefad825fa6616c0d6eab01390dccb6` (local, not pushed): `de619f0` carried out §9; `58a4d8a` added the readings of §7 that were missing for K4a, K4b and K6b | |
| Uncommitted files | `apps/web/next-env.d.ts`, `package.json` (adds `allowScripts` only); neither is part of the tested code | their diff is printed in each log header |
| PostgreSQL | **target: PostgreSQL 16** (major version 16, any minor) (founder). Prepared binaries: `postgres (PostgreSQL) 16.16` (`--version`). The 19.0 series on `f0bbd21` is kept only as an older result to compare with | `server_version` is printed by each run and must be 16 (decisions 65, 66) |
| Node | v24.22.3 | printed in each log header |
| Binary package, integrity, `postgres --version` | `@embedded-postgres/windows-x64` 16.16.0-beta.19, `.local/pg16/` (decisions 68, 70); registry integrity `sha512-gZaGX69jDQLBTVfw0NjgmsJvMVSkdaS24z/jXRgfpQX4oiQ2KGIGsxEpAleCGGYC7ZxWEZcAo7yGHhE0IXGQhg==`; package SHA-256 `77dd8768251d210428309a57c5619be138fbb9c8b59f8ba2358e9e13394fd94a`; `postgres.exe` `b2c24e922b8f9598ddae1ca1a056c5143a8c62087d94ab3dd76dc06f811e621f`; no package script was run. The project dependency stays 19.0.0-beta.20 | checked by `run.sh` |
| Wrapper `run.sh` SHA-256 | `a1ff6d96d0070677aade18aaac0e6a074236af3ad8a3105b37bc7012b3389775` (`.local/reports/phase-11-r-main-58a4d8a/run.sh`); `--check` passed, nothing run | |
| Target database | harness embedded cluster started from the binaries above (`LSC_EMBEDDED_PG_BIN_DIR`), temporary `lsc_test_*`, one cluster per scenario file; `TEST_DATABASE_ADMIN_URL` and `PGOPTIONS` unset; guard unchanged | database names are printed by the run |
| Runs | one shake-down, not evidence (decision 72): carried out on `de619f0`, **before** `58a4d8a`. Then one main run per scenario: `run.sh --run` runs k1a, k4, k5, k6 once each and refuses a second run | |
| Approval to run | shake-down: given and used. **Main run: none** | founder (open points a, k) |

### 1.1 Files to lock (blob at `58a4d8a`)

| Group | File | Blob |
|---|---|---|
| Tests in scope | `apps/api/test/concurrency/k4.repro.ts` | `b9734ba` |
| | `apps/api/test/concurrency/k5.repro.ts` | `20a3e19` |
| | `apps/api/test/concurrency/k6.repro.ts` | `7f7a82c` |
| | `apps/api/test/concurrency/k1a.repro.ts` | `ed6311d` |
| Support | `apps/api/test/support/concurrency.ts` | `76bc226` |
| | `apps/api/test/support/harness.ts` | `ec7019c` |
| | `apps/api/test/support/world.ts` | `26f5347` |
| | `apps/api/test/support/flows.ts` | `a491c16` |
| | `apps/api/test/support/global-setup.ts` | `77a9060` |
| Config | `apps/api/vitest.concurrency.config.ts` | `900d978` |
| | `apps/api/package.json` | `deebaa1` |
| | `apps/api/tsconfig.json` | `2aea9b3` |
| | `apps/api/tsconfig.test.json` | `d6c991b` |
| | `tsconfig.base.json` | `a1ea425` |
| | `package.json` | `7d604a7` |
| | `package-lock.json` | `8f4df91` |
| | `.nvmrc` | `a45fd52` |
| Trees | `apps/api/src` | `c282383` |
| | `packages/db` | `3c2a92a` |
| | `packages/db/src/embedded.ts` | `1252411` |

**Reading the rest of this draft.** Statements about what "the code at `f0bbd21`" does (labels, assertions, missing readings, §9) describe the state before stage 1. The code under test is `58a4d8a`, where §9 was carried out. Differences from the words of §9, to be judged by the founder: the stop for a server that is not 16 is in a separate guard used by the R scenarios, so that K0 and the probes still run; `committed` and `rolledBack` of the cycle result are named `returnedOk` and `returnedError`.

## 2. Classification rules (restating `TEST_STRATEGY.md` §6.2–§6.3; §6 is the single source)

**R has exactly two results.**

| Result | Meaning, in the words of §6.3 |
|---|---|
| `REPRODUCED` | "Every synchronisation point was observed and the predicted failure occurred. The defect exists" |
| `NOT REPRODUCED` | "Every point was observed and the predicted failure did not occur. This refutes the hypothesis for this interleaving only" |

- `NOT REPRODUCED` does not mean fixed, is not a pass and closes no finding.
- If every point was observed, the predicted failure did not occur and a different error appeared, the result stays `NOT REPRODUCED` and the other error is reported with it.

**`INVALID RUN`** — a label about the validity of a run, **not a result**.
- Use it **only** when the verification conditions were not established or not carried out in full: a problem of set-up or execution. §6.3 gives as examples: a harness failure; a required synchronisation point was not reached; an environment error before the verification scenario completed.
- Do not use it when the run is valid but what it shows is not enough to conclude, nor merely because the target failure did not appear in a valid run.
- It is not counted among the valid runs. Report the cause and the evidence that makes the run invalid. It is never turned automatically into `NOT REPRODUCED`, `PASS`, `FAIL` or `INCONCLUSIVE`.

**`NO R RESULT`** — a record, **not a third result**.
- Use it **only** when the run is valid but one or more observations needed to decide between the two results are missing.
- Record the missing evidence or observation, the cause and how it will be remedied.
- It is not turned into `NOT REPRODUCED` or `INVALID RUN` and is not counted among the valid R runs that reached a conclusion. The run may be repeated once the collection of evidence has been fixed.

**`INCONCLUSIVE` is a C result.** It is never used for R.

**Invariants (§6.3):** each listed invariant is recorded **holds**, **violated** or **not measured**; `not measured` is never counted as met. The R result does not change when the observations needed to decide are there; every invariant not measured must be stated.

**Preconditions of R (§6.2):** the hypothesis is written (transactions, resources, expected failure); the set-up data and synchronisation points are listed; the target is a temporary `lsc_test_*` database; the founder has approved the run.

**Rules of this draft that are not in §6** (agreed by the founder, decision 73; they widen no definition):
- No run is repeated without the founder's approval, and every run is reported.
- A case that the definitions above do not settle clearly is reported with its observations and cause, and left to the founder to classify. The draft adds no rule for it. Transactions that do not settle after S is released are not such a case: K46-P3 is not reached (§2.1 row 1).
- **The code at `f0bbd21` still prints `INCONCLUSIVE`** (`concurrency.ts` lines 121–176 and 220–255, `k1a.repro.ts` line 106), including when a synchronisation point is not reached. That text has no standing as an R classification.
- **The code at `f0bbd21` also labels and asserts `R REPRODUCED` by itself**: `runCycle` sets it from "one `40P01`, the other committed" (`concurrency.ts` 255) and `k4`, `k5`, `k6` assert it; `k1a` builds a boolean `reproduced`, prints a verdict from it and asserts the boolean (line 112). This does not meet §2.1 and §2.2. It is not changed (editing the code is not permitted).

### 2.1 Founder's criteria for K4–K6 (confirmed 2026-11-29)

These state what "the predicted failure occurred" means for the deadlock scenarios. They apply to new runs; they accept nothing about the `f0bbd21` series. `TEST_STRATEGY.md` is not changed.

**Matching level.** The evidence matches the predicted cycle of §5.2 on: PID, lock type, the statement and synchronisation point where they can be observed (P1, E1), and the resource **as PostgreSQL reports it**. Proving the exact identity of every row is not required.

**E2.**
- The PostgreSQL `detail` of the error **counts as observation of E2** when it shows the two waits forming the predicted cycle, with matching PIDs and lock types.
- E2 is matched by PID, lock type and reported resource. **No statement is required for E2**: `detail` does not give one.
- If `detail` is not enough to determine the cycle, E2 is **not inferred**. A `40P01` alone says nothing about E2.
- Polling `pg_locks` / `pg_blocking_pids` is **supplementary, never required**. If polling is allowed and misses the window, record that limit; the run does not become `NO R RESULT` for that reason when `detail` gives enough.

**What may not be claimed.**
- A cycle of `ShareLock on transaction N` may be confirmed at the level of PID and lock type only. The report must **not** claim that each operation or row was verified, and must state that this evidence **cannot tell the predicted cycle apart from another cycle** of the same lock type between the same two transactions. This matters most where both edges are of this type (K4c, K6b, K6c).
- From `detail` alone, never claim that the row was order B, batch B2, variant V or any other particular row.
- For the unique-key waits of K6c and K6d, no `ctid` look-up is forced: it has not been verified.

**Advisory lock.** It is verified to be the expected audit lock only if the numbers of the tenant's audit key are recorded and match those of `detail` (Q-AUDITKEY, §4).

- **Not verified** (for example the key was not recorded): the report marks the identity of the lock as not verified and **must not claim that the E2 edge is confirmed**. **Where that advisory lock is a required resource and edge of the predicted cycle** and the resource cannot be verified, the data needed for the comparison is missing: `NO R RESULT` (row 3 below; decision 51). The rows above it still apply first (an invalid run, no deadlock), and a deadlock that other data shows to be another cycle falls under row 4.
- **Recorded and not matching:** the waiter is blocked on another resource than predicted. That is a different cycle, handled by the table below.
- The advisory lock is a required edge (E2) of the predicted cycle in K4a, K4b1, K4b2, K4d, K5a, K5b and K6d (§5.2). **This condition does not apply to K4c, K6b and K6c**, whose predicted cycles have no advisory lock.

**`where` (CONTEXT) field.** Collect it when the `40P01` error carries it. It is supplementary evidence about **one side only**, has not been checked on these scenarios, and is **not required**.

**Classification of a K4–K6 run (decisions 19, 26, 33, 34, 37, 46, 49, 51, 64–66).** The rows are applied **in this order**; the first that applies decides.

| Order | Situation | Classification |
|---|---|---|
| 1 | A required synchronisation point not reached, or the run not carried out according to procedure | `INVALID RUN` |
| 2 | All points reached, no deadlock | `NOT REPRODUCED` |
| 3 | A `40P01`, but the data is not enough to determine whether the deadlock matches the predicted cycle | `NO R RESULT` |
| 4 | The deadlock is verified and its cycle is **another one** than predicted | `NOT REPRODUCED`; the deadlock that occurred is recorded as it was. A missing commit observation does not turn this into `NO R RESULT` |
| 5a | The predicted cycle is confirmed, and the commit of the transaction that must survive is **verified by query from the independent connection** (§9.3) | `REPRODUCED` |
| 5b | The predicted cycle is confirmed, and that transaction is observed **not** to have committed | `NOT REPRODUCED` for the scenario hypothesis; the deadlock cycle is recorded as reproduced (below) |
| 5c | The predicted cycle is confirmed, but that commit — **needed to prove the predicted deadlock scenario** — cannot be verified from the independent connection (including a transaction that leaves nothing a query can show) | not `REPRODUCED`; `NO R RESULT`. This covers K6b when T2 receives the `40P01` (decision 37) |

**A failed query (decisions 64–66).** The rows above are applied in their order and no row is added. What a failed query leads to depends on its role (§9.3, "Query failures"): a query or event on which a synchronisation point or the set-up rests, including `SERVER`, gives `INVALID RUN` (row 1), as does a `server_version` that is read and is not PostgreSQL 16 (major version 16, any minor) (decisions 65, 66); missing required result evidence gives `NO R RESULT` where the rows above need that evidence (rows 3, 5c); a supporting query changes nothing; an invariant query makes the invariant `not measured`. A verification condition that is not established also falls under row 1, by `TEST_STRATEGY.md` §6.3.

**What decision 46 refines (decision 49).** It refines decisions 33 and 37 **only** as to when missing commit evidence of K4–K6 gives `NO R RESULT`:

- of 33: "without a verified commit of the needed transaction there is no `REPRODUCED`" stays. The needed commit is that of the predicted deadlock scenario; its absence gives `NO R RESULT` only where the predicted cycle is confirmed (row 5c);
- of 37: "if T2 receives `40P01` and no independent trace of T1's commit verifies it, `NO R RESULT`" applies where the predicted cycle is confirmed.

It does **not** mean that every deadlock with missing commit evidence is `NO R RESULT`: a verified deadlock of another cycle is `NOT REPRODUCED` (row 4). Everything else in 33 and 37 stays in force.

A different deadlock is a real observation and is reported, but it does not reproduce the hypothesis. The hypothesis is not rewritten to fit it.

**A `40P01`, but the other transaction does not commit.** Two statements are made and kept apart.

| Statement | What it answers | Possible answers |
|---|---|---|
| **Deadlock cycle** | does the evidence match the cycle of §5.2? | cycle confirmed / another cycle / not determinable |
| **Scenario outcome** | were all conditions of the predicted failure met (§3), including that the other transaction committed? | met / not met / not observed |

- The cycle may be reported as confirmed while the scenario outcome is not met. **The run is then not labelled `REPRODUCED` for the hypothesis as a whole.** The report records the confirmed cycle, what happened to the other transaction, and its SQLSTATE and `detail`.
- Whether the commit was not observed (a missing observation) or did not happen is stated. A set-up or execution problem that caused it makes the run `INVALID RUN`. Where the predicted cycle is confirmed, a commit that was not observed at all falls under the definition of `NO R RESULT` in §2 (row 5c); for another cycle row 4 applies. **A call that returned without error is not an observation of a commit** (decision 33): the commit is observed only by query from the independent connection (§9.3).

**Valid run, predicted cycle confirmed, the other transaction did not commit (decision 26):**

| Statement | Record |
|---|---|
| The deadlock cycle (phenomenon) | **recorded as reproduced** |
| The scenario hypothesis as a whole | **`NOT REPRODUCED`** |

- The report gives the state of the other transaction, its SQLSTATE and the cause **as far as it was observed**.
- **No cause is guessed.** Where the evidence does not show why it did not commit, the report says that the cause is not known.
- The record about the cycle is an observation written in the report. It is not a second R result and does not make the scenario `REPRODUCED`: the run's R result is `NOT REPRODUCED` (R has only two results, decision 6).

### 2.2 K1a, and who classifies

- **K1a does not use the `40P01` criteria.** It keeps its own hypothesis: the worker whose lease expired writes over the outcome the other worker recorded (§5, §5.1). A K1a run is classified by §5.1.2 (decision 38).
- **Tests only collect and print evidence. The person who writes the report classifies each run by hand**, with the reasons. No test labels a run `REPRODUCED`, in particular not because a `40P01` appeared.
- **The exit code of a test run is not an R result.** It says only whether the test process and whatever it still asserts passed. The R result exists only in the report.

## 3. Common observations (every scenario)

| # | Observation | When |
|---|---|---|
| O1 | `SERVER` line: server version as answered by the server | once per database |
| O2 | Audit chain (Q-AUDIT) | after set-up and before S opens; after both transactions end |
| O3 | Business state (queries of §5, §7) printed on its own line | before S opens; after |
| O4 | For each wait: PID, transaction name, statement, blocking PID | at each synchronisation point |
| O5 | Outcome of each transaction; SQLSTATE and `detail` of any error, complete and unshortened | end |
| O6 | Ids used by the set-up (orders, payments, comments, versions) | before S opens |
| O7 | Header: commit, uncommitted files, command, database, blobs, binary version | log header |
| O8 | The tenant's audit key numbers (Q-AUDITKEY), for comparison with advisory numbers in `detail` (§2.1). K4–K6 | before S opens |
| O9 | `where` (CONTEXT) of a `40P01` error, when present. Supplementary, not required | end |

Synchronisation points of K4–K6: **P1** `first` waits on S (`pg_blocking_pids`); **P2** `second` waits on `first`; **K46-P3** S rolls back and both settle. (K1a has its own points, §5; its third point is **K1a-P3** and means something else.)

**Predicted failure of K4–K6:** exactly one transaction ends with SQLSTATE `40P01`, the other commits, **and the evidence matches the predicted cycle of §5.2** at the level set in §2.1. "The other commits" is verified by query from the independent connection (§9.3), not by the return of the call. Either victim counts. A `40P01` by itself is not enough. Where the cycle is confirmed but the other transaction did not commit, the scenario is `NOT REPRODUCED` and the cycle is recorded apart (§2.1). A situation that §2.1 does not name falls under the last rules of §2: reported with its observations, and left to the founder.

P1 and P2 observe the P1 and E1 edges. E2 has no synchronisation point; its evidence is `detail` (§2.1).

## 4. SQL — static review only; not executed

The queries on application tables were checked against the migrations (VERIFIED static). `SERVER`, Q-AUDITKEY, Q-ACT, Q-POOL and Q-TA1–Q-TA4 read server settings, catalogs or system views: the migrations do not verify them; they have **not been executed** and their syntax and behaviour are **NOT RUN**. No query of this section has been executed as part of this draft. Q-AUDITKEY reads the catalog `pg_database`. It is **not** one of the application-table queries checked against the migrations: it is **NOT VERIFIED** by the migrations, this draft records no review of it against the PostgreSQL source (**NOT VERIFIED**), and it has not been executed (**NOT RUN**).

Schema read from `packages/db/migrations` 0001–0038. `$1` is the tenant id unless stated. The admin connection is a superuser and bypasses RLS, so **every query that reads tenant-scoped data filters by tenant**; this includes Q-RESULT and the L1–L3 readings, which filter by `tenant_id` and `export_item_id`. `SERVER`, Q-ACT, Q-POOL and the Q-TA queries read server information (settings, catalogs, `pg_stat_activity`), not tenant data, and are bounded by their own conditions; Q-AUDITKEY computes a number from the tenant id and reads no tenant row. The tenant filter is a change from the first proposal, where Q-COMMENTS, Q-ITEMS, Q-ORDER, Q-DRIFT, Q-REQ, Q-PAY, Q-CONS and Q-SIM had no or only partial tenant filters.

```sql
-- SERVER
SELECT current_setting('server_version') AS server_version,
       current_setting('server_version_num') AS server_version_num,
       version() AS full_version;

-- Q-AUDIT
SELECT ok, events_checked, first_bad_seq, reason, head_hash FROM audit_verify_chain($1);

-- Q-AUDITKEY   the numbers PostgreSQL prints for the tenant's audit advisory lock:
--              "advisory lock [database_oid,classid,objid,objsubid]"
SELECT (SELECT oid FROM pg_database WHERE datname = current_database()) AS database_oid,
       ((k.v >> 32) & 4294967295) AS classid, (k.v & 4294967295) AS objid, 1 AS objsubid
  FROM (SELECT hashtextextended('audit:' || $1::text, 0) AS v) k;

-- Q-COMMENTS   ($2 text[]: platform_comment_id)
SELECT platform_comment_id, parse_status, order_item_id
  FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = ANY($2) ORDER BY 1;

-- Q-ITEMS      ($2 uuid[]: order ids)   order_items.source_comment_id is text
SELECT order_id, id, variant_id, quantity, status, source_comment_id
  FROM order_items WHERE tenant_id = $1 AND order_id = ANY($2) ORDER BY order_id, id;

-- Q-ORDER      ($2 uuid[])
SELECT id, version, status, notes FROM orders WHERE tenant_id = $1 AND id = ANY($2) ORDER BY id;

-- Q-DRIFT      ($2 uuid[]: export version ids)
SELECT i.version_id, i.order_id, i.order_version AS snapshot_version, o.version AS live_version
  FROM order_export_items i
  JOIN orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
 WHERE i.tenant_id = $1 AND i.version_id = ANY($2) ORDER BY 1, 2;

-- Q-REQ        ($2 uuid[]: export version ids)
SELECT version_id, status, close_reason FROM order_approval_requests
 WHERE tenant_id = $1 AND version_id = ANY($2) ORDER BY version_id;

-- Q-PAY        ($2 uuid[]: order ids)
SELECT id, order_id, status, reconciliation_status, amount::text AS amount
  FROM payment_transactions WHERE tenant_id = $1 AND order_id = ANY($2) ORDER BY order_id, id;

-- Q-RECON      ($2 text[]: file names)   LEFT JOIN: a run without lines must still show
SELECT r.filename, i.line_no, i.line_key, i.status, i.order_id, i.transaction_id
  FROM reconciliation_runs r
  LEFT JOIN reconciliation_items i ON i.tenant_id = r.tenant_id AND i.run_id = r.id
 WHERE r.tenant_id = $1 AND r.filename = ANY($2) ORDER BY 1, 2;

-- Q-CONS       ($2 uuid: livestream)
SELECT run_no, trigger, status FROM consolidation_runs
 WHERE tenant_id = $1 AND livestream_id = $2 ORDER BY run_no;

-- Q-SIM        ($2 uuid: shipping account, $3 text: client order code)
SELECT count(*)::int AS n, min(waybill) AS waybill FROM carrier_sim_orders
 WHERE tenant_id = $1 AND shipping_account_id = $2 AND client_order_code = $3;

-- Q-RESULT     (K1a, L1, L2, L3) $1 uuid: tenant id, $2 uuid: export item id of the approval item under test
--              admin pool; at most one row (UNIQUE (tenant_id, export_item_id))
SELECT id,
       status, waybill, cod_accepted::text AS cod_accepted, last_error_code, exception_code,   -- compared
       updated_at, lease_until, attempts                                                       -- recorded only
  FROM carrier_batch_results
 WHERE tenant_id = $1 AND export_item_id = $2;

-- Q-SIMS       (K1a) $2 text: the waybill S inserted; expected 0 after S has rolled back
SELECT count(*)::int AS n FROM carrier_sim_orders WHERE tenant_id = $1 AND waybill = $2;

-- Q-ACT        (K1a, P1 and K1a-P3) $1 text: application name of A's pool, $2 int: the PID seen waiting at P1
SELECT pid, application_name, state, wait_event_type, wait_event, xact_start, query_start,
       pg_blocking_pids(pid) AS blocked_by, query
  FROM pg_stat_activity
 WHERE datname = current_database() AND application_name = $1 AND pid = $2;

-- Q-POOL       (K1a, after P4, before L3; decision 53) $1 text: the exact application name of A's pool
--              admin pool; one statement of its own, outside any transaction block; run once.
--              Every backend of that name: no PID filter, no prefix match. Criteria in §5.1.1
SELECT pid, application_name, state, xact_start, state_change, query_start
  FROM pg_stat_activity
 WHERE datname = current_database() AND application_name = $1
 ORDER BY pid;

-- Q-TA1..Q-TA4 (K1a, decision 54, part (a)) on the PostgreSQL 16 target, admin pool, in the run, after set-up and before S opens (decision 56);
--              no parameter. Criteria in §5.1.1. NOT RUN
-- Q-TA1  the admin session's view: supplementary only, never evidence for a backend of A's pool
SELECT setting, source, boot_val, reset_val, pending_restart FROM pg_settings WHERE name = 'track_activities';
-- Q-TA2  entries in the configuration files
SELECT sourcefile, sourceline, setting, applied, error FROM pg_file_settings WHERE lower(name) = 'track_activities';
-- Q-TA3  stored settings that apply to lsc_app and the target database
SELECT setrole, setdatabase, setconfig FROM pg_db_role_setting
 WHERE setrole IN (0::oid, 'lsc_app'::regrole::oid)
   AND setdatabase IN (0::oid, (SELECT oid FROM pg_database WHERE datname = current_database()));
-- Q-TA4  whether lsc_app could set it
SELECT has_parameter_privilege('lsc_app', 'track_activities', 'SET') AS can_set,
       (SELECT rolsuper FROM pg_roles WHERE rolname = 'lsc_app') AS is_superuser;

-- Q-AUDITBASE  (K1a) taken after set-up, before S opens
SELECT coalesce(max(seq), 0)::bigint AS baseline_seq FROM audit_logs WHERE tenant_id = $1;

-- Q-AUDITROW   (K1a) $2 bigint: a sequence number; returns every audit event of the tenant after it
SELECT seq, occurred_at, action, entity_type, entity_id,
       data->>'status' AS status, data->>'errorCode' AS error_code, data->>'waybill' AS waybill,
       actor_user_id
  FROM audit_logs WHERE tenant_id = $1 AND seq > $2 ORDER BY seq;

-- Q-VER        ($2 uuid[]: export batch ids)
SELECT batch_id, id, version_no, status FROM order_export_versions
 WHERE tenant_id = $1 AND batch_id = ANY($2) ORDER BY batch_id, version_no;

-- Q-DEC        ($2 uuid[]: export version ids)
SELECT export_version_id, decision, resulting_status FROM approval_decisions
 WHERE tenant_id = $1 AND export_version_id = ANY($2) ORDER BY export_version_id;

-- Q-REVIEW     ($2 uuid: comment id)
SELECT id, kind, status FROM review_queue_items WHERE tenant_id = $1 AND comment_id = $2 ORDER BY created_at;
```

Limits of these queries:
- **Q-DRIFT** shows that an order row changed after the snapshot. It does **not** show that the live content hash differs: that stays INFERRED, and **no conclusion about a changed content hash may be drawn from Q-DRIFT**.
- **Q-SIM** sees committed rows only. An uncommitted insert is invisible to it.
- Q-RECON does not show rows of S in K6c (uncommitted).

### 4.1 K1a: baseline and cut points of the audit events

| Point | When | Query | Gives |
|---|---|---|---|
| B0 | after set-up, **before S opens** (so before A starts) | Q-AUDITBASE, with Q-AUDIT | `baseline_seq` |
| B1 | after B's call has ended, S not yet rolled back; **before** the K1a-P3 check on A (§5.1.1) | Q-AUDITROW with `$2 = baseline_seq` | events written up to K1a-P3; its largest `seq` is `k1a_p3_seq` (if no row, `k1a_p3_seq = baseline_seq`) |
| B2 | after P4 and after the Q-POOL reading, **whatever its result** | Q-AUDITROW with `$2 = k1a_p3_seq` | events written after K1a-P3; **supporting evidence only**, never commit evidence |

- No filter on `entity_id` at B0: the result row does not exist yet. The `carrier_result` events are picked out of the output by `entity_type`.
- `seq` is assigned by the insert trigger under the per-tenant advisory lock, which is held to commit (VERIFIED static, `0006`), so a later `seq` cannot commit before an earlier one.
- A's `shipping.submission_requested` event is committed before P1 and therefore appears at B1.

### 4.2 Can an audit event name the worker that wrote it? **No** (VERIFIED static)

`audit_logs` has: `tenant_id`, `seq`, `id`, `occurred_at`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `data`, `prev_hash`, `hash` (`0001`, renamed by `0006`; no column added later). The writer inserts only `tenant_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `data` (`pg-audit-log.ts`). There is no backend PID, application name, request id or worker id, and the data of the submission events carries none. K1a passes the same actor to A and to B.

**Attribution of an audit event to A or B therefore stays INFERRED.** The order of the events, the B1/B2 cut and a match of `status`, `errorCode` or `waybill` with the value each call returned strengthen the inference; they do not turn it into an observation. Giving A and B different actor users would change the set-up of the scenario and is not adopted here.

**The missing worker column does not discard the K1a evidence** (decision 36). The events, their order and the persisted states remain observations; only the statement *who wrote* them is limited. A writer is never recorded as VERIFIED without direct evidence of identity. Where there is only the order of events and the state of the data, the statement is recorded as INFERRED with its ground. What is enough to conclude that A wrote over B's result is decided: the chain L1–L3, with the attribution to A and B stated as INFERRED (decision 38, §5.1.2).

### 4.3 `audit_verify_chain` (VERIFIED static)

Latest definition: `0006_rename_to_directive_names.sql` (replaces `0002`). No later `CREATE`, `REPLACE` or `ALTER FUNCTION` was found.

- Signature: `audit_verify_chain(p_tenant uuid) RETURNS TABLE (ok boolean, events_checked bigint, first_bad_seq bigint, reason text, head_hash text)`; `LANGUAGE plpgsql STABLE`; no `SECURITY DEFINER`.
- It reads `audit_logs` of the tenant in `seq` order and checks, per row: sequence without gap, `prev_hash` equal to the previous hash, and `hash` equal to `audit_event_hash(...)` (`sql STABLE`, a SHA-256 over the row).
- Returns exactly one row. Success: `ok = true`, `events_checked` = number of rows, `first_bad_seq` and `reason` NULL, `head_hash` = hash of the last row (64 zeros when there is no row). Failure: `ok = false`, `events_checked` = rows examined up to the bad one, `first_bad_seq`, `reason` in `sequence gap` / `prev_hash mismatch` / `hash mismatch`, `head_hash` NULL.
- Side effects: the body contains no write and no explicit lock; being `STABLE`, PostgreSQL does not allow data changes inside it. It takes the ordinary read lock on `audit_logs`; it does not take the audit advisory lock (that is the insert trigger). No side effect is INFERRED from the definition and PostgreSQL rules; not tested by comparing the database before and after.
- Pitfall: a wrong tenant id, or a role limited by RLS without tenant context, gives `ok = true` with `events_checked = 0`. **A result with 0 events is treated as not measured.**
- `bigint` columns arrive in the driver as strings.

## 5. Set-up, resources and synchronisation points

All data is synthetic (`TEST-*`). T1 and T2 are real use cases in separate Nest applications with their own `application_name`. K4a–K4d share one tenant (state accumulates from one scenario to the next); K5a, K5b, K6b, K6c, K6d and K1a each use their own tenant.

**Classes in the last column** (as in §5.2): "taken" — the statement that takes the resource is on the path of that use case (VERIFIED static); "blocks" — that the other request is blocked by it follows PostgreSQL locking rules (INFERRED). Nothing in the column is verified by observation.

| ID | Finding | Set-up | S holds | first (P1) | second (P2) | Resources in the predicted cycle |
|---|---|---|---|---|---|---|
| K4a | CONS-1a | live with K41→X (stock 20); authors a1, a2 each ordered once; batch of two new K41 comments | summary row of order B (a2) `FOR UPDATE` | T2 `UpdateOrder` B (notes) | T1 `ImportComments` batch | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ order row B held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K4b1 | CONS-1b | live K42→X, K43→V; batch a1 K42, a2 K43; a separate manual order C with one item of W | summary row of C | T2 `AddOrderItem` V to C | T1 `ImportComments` | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ variant V held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K4b2 | CONS-1b | as K4b1, but T2's order is a draft of a second live (K44→V) | summary row of that draft | T2 `ImportComments` on the second live | T1 `ImportComments` | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ variant V held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K4c | CONS-1c | live K45→V, K46→X; drafts A (a1), B (a2); batch a1 K45, a2 K46 | summary row of A | T1 `ImportComments` | T2 `AddOrderItem` V to B | variant V held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ order row B held by T2 [VERIFIED (static): taken; INFERRED: blocks]; no audit lock |
| K4d | REC-1a | automatic match and verify on; manual orders A, B (item of K4D); pending payment P 41001 on A; statement: line 1 = 41001 for A, line 2 = 42002 for B | summary row of B | T2 `RecordPayment` B 43003 | T1 `ImportBankStatement` | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks; INFERRED: the verify branch is taken] ↔ order row B held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K5a | DL-1 | `approvedScenario` (three orders paid, deposit, unpaid; version approved); then notes of `unpaid` edited | summary row of O = `deposit` | T2 `UpdateOrder` O | T1 `MarkStaleVersions({orderId: unpaid})` | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ order row O held by T2 [VERIFIED (static): taken; INFERRED: blocks; INFERRED: the blocking item is the one of O] |
| K5b | DL-2 | two pending batches B1, B2 with open requests; notes of B1's order edited | approval request of B2 | T2 `DecideApproval` B2 `APPROVE_ALL` | T1 `MarkStaleVersions({all: true})` | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ batch row B2 held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K6b | CONS-1e | live K61 (stock 20); comment D `K61` and comment C `K61 x50` imported; C is `NEEDS_REVIEW` with an open review item | comment D `FOR UPDATE` | T1 `ImportComments` [D, C] | T2 `ResolveReviewItem` C (`CREATE_ITEM`, qty 1) | livestream row held by T1 [VERIFIED (static): taken; INFERRED: blocks] ↔ comment C held by T2 [VERIFIED (static): taken; INFERRED: blocks] |
| K6c | REC-1b | default reconciliation policy; stock 1; two comments (the later one imported first); live ended; one order line ACTIVE, one WAITLISTED; orders lo < hi by id; statement: line 1 for hi, line 2 for lo | uncommitted statement run and line with the `line_key` of line 2 | T1 `ImportBankStatement` | T2 `ConsolidateLivestream` `MANUAL` | order row hi held by T1 [VERIFIED (static): taken; INFERRED: blocks; INFERRED: which order is hi] ↔ order row lo held by T2 [VERIFIED (static): taken; INFERRED: blocks; INFERRED: which order is lo] |
| K6d | REC-1c | automatic verify on; pending payments P 61001, Q 62002; file 1 = [P line, line Y]; file 2 = [line Y, Q line] | payment Q `FOR UPDATE` | T2 import file 2 | T1 import file 1 | audit lock held by T1 [VERIFIED (static): taken; INFERRED: blocks; INFERRED: the verify branch is taken] ↔ unique key of line Y held by T2 [VERIFIED (static): taken; INFERRED: blocks] |

**K1a (TF-1)** — different shape.
- Set-up: simulated GHTK shipping account; `approvedScenario`; approval item of the `paid` order; S inserts, uncommitted, a `carrier_sim_orders` row for its client order code.
- P1: A (`SubmitApprovedItem`) waits on S at the simulator insert, row `REQUESTING`. Recorded with Q-ACT: PID, `xact_start`, `query_start`.
- P2: `lease_until` of that one row is set to the past by the test `UPDATE` (the one write approved earlier; it needs approval again for a new run). Connections and transactions: §5.1.
- K1a-P3: **A is still waiting on S when B records its result**, confirmed as in §5.1.1. It is a condition about A's wait. It is **not** a condition about the state of the row.
- P4: S's `ROLLBACK` has returned and A's call has ended. P4 is a synchronisation point, **not commit evidence**: it shows neither that A committed anything nor, by itself, that S rolled back (decision 53).
- State of the result row before and after B: **observation only**, recorded and never a condition of a point or an assertion about the business result. The report writer uses it to classify the run (§5.1.2, decision 42); the test does not.
- Predicted failure: A writes over the outcome B recorded. Judged by the chain L1–L3 of §5.1.2: the persisted result changes from X to Y. That B wrote X and A wrote Y is INFERRED.

### 5.1 K1a flow around P2, read from the code at `f0bbd21`

**Outcome of the review: no contradiction was found, so K1a stays eligible for this PRE-RUN.** The review is static; the rows marked INFERRED are not observed.

| Step | Connection and transaction | What happens | Class |
|---|---|---|---|
| S | `Session`: its own `pg.Client` on the admin URL, `BEGIN`, always `ROLLBACK` | inserts into `carrier_sim_orders` and does not commit: **S owns the uncommitted row** and the unique key `(tenant_id, shipping_account_id, client_order_code)` | VERIFIED static (`k1a.repro.ts` 64–70, `concurrency.ts` `Session`, `0026`) |
| A, transaction 1 | T1 application pool, `inTenant` | inserts the result row `REQUESTING` with `lease_until` = now + 2 minutes and the audit event `shipping.submission_requested`; **commits** before the carrier call | VERIFIED static (`submit-approved-item.ts` 50–114, repository `insertRequesting`) |
| A, carrier call | a second transaction on the T1 pool, opened by `SimulatedCarrier.createOrder` | reads no committed simulator order, then its `INSERT` waits on S's unique key (P1). It does not lock the result row | VERIFIED static (`simulated-carrier.ts` 38–59); the wait is observed in the `f0bbd21` series |
| P2 `UPDATE lease_until` | the test's **admin pool** (`admin.query`), a connection other than S's; no `BEGIN`, so one statement in its own transaction | sets the lease of that row to one second ago. The row is committed and not locked by A or S, so it does not wait. The guard trigger returns at once while the status stays `REQUESTING` | VERIFIED static (`k1a.repro.ts` 77, `0027` lines 49–65); autocommit is PostgreSQL behaviour (INFERRED); one row updated and `lease_active` false observed |
| B, transaction 1 | T2 application pool | locks the result row (`FOR UPDATE`), sees `REQUESTING` with an expired lease, **takes the lease** (+2 minutes), plans a `LOOKUP`; commits | VERIFIED static (lines 60–69, repository `lease`); the new lease value is not printed in a run |
| B, lookup | another transaction on the T2 pool, `findByClientCode` | a plain `SELECT` of `carrier_sim_orders`: it **cannot see** S's uncommitted row or A's pending insert, and does not wait on them → `ABSENT` | VERIFIED static (`simulated-carrier.ts` 67–75, 101–105); isolation `READ COMMITTED` is the server default, none set in the code read (INFERRED); `calls` B create 0, lookup 1 observed |
| B, transaction 3 | T2 application pool | records `FAILED_RETRYABLE` (`ABSENT_AFTER_UNKNOWN`), sets `lease_until` to NULL, writes the audit event; commits while S is still open | VERIFIED static; the row state is observed |
| P4 | S issues `ROLLBACK` and it returns; A's call ends | P4 consists of these only. It is not commit evidence (decision 53): it shows neither that A committed nor what the final state is. **Expected from the code, not shown by P4:** A's insert proceeds, A's carrier transaction commits and A's last transaction records `SUCCEEDED`; the trigger allows `FAILED_RETRYABLE` → `SUCCEEDED` | VERIFIED static for what the trigger allows (`0027` lines 57–65); the rest of the expected behaviour is not verified by P4. A final state was observed only in the old R series on PostgreSQL 19.0 (version INFERRED), which is **not accepted** |

How B observes state: only through committed rows — the result row committed by A's first transaction (with the lease changed by the test `UPDATE`) and no simulator order.

Not proven by reading the code:
- that A is still waiting at the moment B records. S holds the key until its rollback and no `lock_timeout` or `statement_timeout` was found in `shared`, `packages/db/src` or the migrations, so this is INFERRED until it is confirmed in a run by §5.1.1;
- what the server's settings are in a run;
- that the interleaving corresponds to anything a real carrier does. The uncommitted row stands for a create that is still in flight, and the `UPDATE` stands for two minutes passing.

#### 5.1.1 K1a-P3, and what counts as committed (founder, 2026-11-29)

**The K1a sequence, in order.** It puts the requirements of this section, §4.1, §5 and §5.1.2 in one place and adds no criterion.

| # | Step |
|---|---|
| 1 | Set-up; `SERVER` |
| 2 | Q-TA1–Q-TA4 and the `PGOPTIONS` check |
| 3 | B0: Q-AUDITBASE, Q-AUDIT; Q-SIM; the count of `SUCCEEDED` rows for the item (§6); business state |
| 4 | Open S and insert; start A |
| 5 | P1: Q-ACT, row `REQUESTING` |
| 6 | P2: lease `UPDATE` |
| 7 | L1 |
| 8 | Start B; await its end |
| 9 | L2; B1; Q-SIM |
| 10 | K1a-P3: Q-ACT |
| 11 | S `ROLLBACK` returns; A's call ends: P4 |
| 12 | Q-POOL, once |
| 13 | L3 |
| 14 | B2; Q-SIM; Q-SIMS; invariants; Q-AUDIT; business state |

The reading of step 13 is L3 only when the checks of step 2 and of step 12 pass (§5.1.1, §5.1.2).

**K1a-P3: the synchronisation.** No `sleep` and no elapsed time stands for it; it is established from the server's own state. All reads use the **admin pool**, a connection that is none of A's, B's or S's (VERIFIED static: `k1a.repro.ts` 27, 30–31, 64). S's PID is read from S's own session (`Session.pid()`).

| Order | Step | Why |
|---|---|---|
| 1 | At P1, Q-ACT: A's backend is waiting on a lock and blocked by S; keep `A_pid`, S's PID, `xact_start`, `query_start` | A is parked before B starts |
| 2 | Await the end of B's call (its promise) | whatever B writes, it has written it |
| 3 | Read what is persisted: the result row (Q-RESULT, link L2). Also record the audit events (B1) and Q-SIM as supporting evidence | B's committed writes, seen from outside |
| 4 | **Then** Q-ACT again, and check all five conditions below | the same statement of A has been waiting from before B started until after B's writes were read |
| 5 | Only then roll S back. P4 is reached when S's `ROLLBACK` has returned and A's call has ended | P4 is a synchronisation point, not commit evidence |

**Conditions of step 4, all required:**

1. the backend has the same PID as at P1 (`A_pid`);
2. the same `xact_start`;
3. the same `query_start`;
4. `wait_event_type = 'Lock'`: A **is still waiting on a lock**;
5. `pg_blocking_pids(A_pid)` **still contains the PID of S**.

- **K1a-P3 is confirmed** only when all five hold. If any one does not hold or cannot be verified (including A's call already ended), K1a-P3 is not reached and the run is **`INVALID RUN`**.
- The check is a synchronisation check: it raises when not confirmed, **after** what was observed has been printed and S has been rolled back.
- Repeating a query until the server shows a state (as `waitBlocked` does for P1, with a short pause between queries) is polling of that state, not a `sleep` used as synchronisation. Step 4 needs one query; if it does not show the five conditions, it is not retried into a pass.
- That unchanged `query_start` and `xact_start` mean one continuous wait is PostgreSQL behaviour (INFERRED). `activity()` in the helper does not return these two columns today.

**B ended without a persisted, independently verified result (decisions 32, 42).** When K1a-P3 is confirmed and the run is valid, but no result of B is shown from the independent connection — L2 cannot be read, **or** L2 shows the same values as L1 in all five compared fields (§5.1.2), even though the row exists:

| Classification | Reason |
|---|---|
| **`NO R RESULT`** | an observation needed to decide is missing |
| not `NOT REPRODUCED` | the hypothesis has not been shown to be false |
| not `INVALID RUN` | the run and its synchronisation were valid |

The report records which evidence is missing (the L2 reading, or any difference between L1 and L2 in the five compared fields), what the queries returned, and why it cannot be concluded whether **A writes over the result of B**: B has not been shown to have recorded a result. A later difference between Y and X cannot be used to conclude `REPRODUCED`. What B's call returned and the audit events are recorded as supporting evidence; neither supplies a missing result, and neither is itself required. If the run or its synchronisation was not valid, it is `INVALID RUN` on that ground.

**When a result can be read** (decision 35): the only conclusion from that reading is that **the result exists at the time of the query**. It does not follow from that reading that B wrote it. That B created it is INFERRED from the order of execution and the code (decision 38), and is reported as an inference. The reading is link L2 of §5.1.2.

**Committed means: seen by query from the independent connection.** A call that returned without error is recorded as what the call returned; **it is not taken as proof of a commit.** The persisted state decides; where the two disagree, both are reported.

| Transaction | Verified by | When | Class of what remains |
|---|---|---|---|
| A, transaction 1 | result row `REQUESTING`. Supporting only: audit `shipping.submission_requested` | at P1; B1 | — |
| P2 `UPDATE` | the `UPDATE` changes exactly one row (decision 71). A read of the lease afterwards is supporting only | after P2 | — |
| B, lease transaction | **cannot be verified by a later state query**: B's last transaction overwrites the lease | — | INFERRED from the code path and B's later writes |
| B, lookup | writes nothing: no commit to verify | — | — |
| B, last transaction | result row, the five compared fields differing from L1 (Q-RESULT, L2). Supporting only: audit result event | step 3 (A still blocked) | which worker wrote it: INFERRED (§4.2) |
| A, carrier transaction | **Supplementary (decision 50):** Q-SIM: one order for the client code, its waybill not the one S inserted | after P4 | not verified unless read; no commit is claimed without it |
| A, last transaction | result row, the five compared fields (Q-RESULT, L3). Supporting only: audit events at B2 (read after the Q-POOL reading, whatever its result) | after P4, and after Q-POOL has met its criteria (below) | which worker wrote it: INFERRED (§4.2) |
| S, rolled back | **Supplementary (decision 50):** Q-SIMS: 0 rows with S's waybill | after P4 | not verified unless read; no rollback is claimed without it |

- That a query of another connection shows only committed data is PostgreSQL behaviour under `READ COMMITTED` (INFERRED).
- A result that cannot be read is a missing observation (§2: `NO R RESULT`), not a commit and not a rollback. This is about the results L1–L3 rest on.

**Commit of A's carrier transaction and rollback of S (decision 50).** Both are **supplementary evidence**.

- Lacking these two alone does **not** give `NO R RESULT` when the required observations L1–L3 are complete and valid.
- Neither the commit of the carrier transaction nor the rollback of S is claimed without evidence; the report says "not verified".
- Where it **cannot be verified that A had finished** when L3 was to be read, L3 is not achieved and the run is `NO R RESULT`, except where decision 57 gives `INVALID RUN` (§5.1.2). How that is verified is fixed by decision 53 (below). Missing independent evidence of a commit never by itself means that P4 failed.
- This does not replace the synchronisation points. The boundary between `INVALID RUN` and `NO R RESULT` is stated in §5.1.2 (decisions 53, 57).

**Verifying that A has finished, for L3: Q-POOL (decision 53).** After P4 and before Y is read, Q-POOL (§4) is run **once** through the admin pool. It is **not retried** to find a passing result.

A is verified to have finished only when **all** of the following hold:

1. `track_activities` is verified for A's pool on the PostgreSQL 16 target, by **both** parts of decision 54 (below);
2. Q-POOL was carried out and its result read validly;
3. the result holds **at least one** backend of A's pool;
4. the backend recorded at P1 (`A_pid`) **is in the result**;
5. **every** backend returned has `state = 'idle'` **and** `xact_start IS NULL`.

If any one does not hold or cannot be verified, A is **not** verified to have finished and L3 is not achieved. The classification follows §5.1.2: where P4 was reached it is `NO R RESULT`, except where decision 57 gives `INVALID RUN`.

**What Q-POOL shows, and what it does not.**

- It shows only that **no transaction of A's pool was open at the moment of the reading**.
- It shows **neither commit nor rollback**, of A's transactions or of S.
- That only A used that pool in the interval concerned, and that A opens no new transaction after its call has ended, remain **`INFERRED`**.
- That A's call returned, with or without error, is **not** by itself evidence for L3.
- Whether Y differs from X plays **no part** in verifying that A has finished.
- A limit, **`INFERRED`** and not a verified observation: the driver may close an idle pooled connection before Q-POOL is read (its idle timeout, about 10 s by default). If the backend seen at P1 does not appear in a Q-POOL result that was read validly, the run is `NO R RESULT`; Q-POOL is **not retried**.

**`track_activities` (decision 53).** `current_setting('track_activities')` read on the admin connection is **not by itself** evidence of the setting of any backend of A's pool, and Q-POOL does not select it.

| Part | State |
|---|---|
| No override of pool A in the repository | `VERIFIED (static)`, by search and reading at `f0bbd21`: the pool is built from the connection string and `max` only (`db.ts` 24); the test adds only `application_name` to the URL (`concurrency.ts` `withAppName`; `global-setup.ts` builds that URL), with no `options` parameter; no `SET track_activities`, no `ALTER ROLE … SET` or `ALTER DATABASE … SET` and no grant of `SET` on a parameter was found in `apps/api/src`, `apps/api/test`, `packages/db/src` or the migrations; `ALTER ROLE` in `migrate.ts` sets role attributes and the password only; the embedded start on Windows passes no server setting except port and host (`embedded.ts`) |
| Startup options from the environment of a run | **MISSING.** The driver (`pg` 8.23.1) takes `options` from `PGOPTIONS` when the connection string has none. A static reading cannot say what the environment of a future run holds |
| Server-level and stored settings on the PostgreSQL 16 target (configuration files, command line, per-role and per-database settings) | **MISSING.** No target exists yet (open point f) |
| How the setting of the backends of pool A is to be verified on the target | **Decided: two parts (decision 54, as refined by decisions 55 and 56, below). NOT RUN** |

**The two parts of decision 54.** `track_activities` is verified for A's pool only when **both** hold. If either fails or cannot be read, condition 1 is not met.

**(a) The sources of the setting, checked on the PostgreSQL 16 target in the run itself, after set-up and before S opens (decision 56).** All must hold:

| Check | Passes when |
|---|---|
| Q-TA1 | `setting = 'on'` and `pending_restart` is false; `source` is recorded. Admin session only: **supplementary** |
| Q-TA2 | no entry for the parameter sets it `off` or carries an error |
| Q-TA3 | no element of any returned `setconfig` sets `track_activities` |
| Q-TA4 | `can_set` is false and `is_superuser` is false |
| Environment of the run | `PGOPTIONS` is not set. Only whether it is set is printed, never its value |

Part (a) alone, including the value read on the admin connection, is **not** evidence for any backend of A's pool.

**(b) Each backend.** Every backend returned by Q-POOL has `state = 'idle'` (condition 5). No further query is made.

**Ground of (b), and its level.** EXTERNAL SOURCE (branch `REL_16_STABLE`, not run, not checked against a target version): in the PostgreSQL 16 source, a backend with the setting off is not reported as `idle`: the first report writes `disabled` and later reports write nothing; before the first report the state is NULL; a reader without permission also sees `state` and `xact_start` as NULL ([`backend_status.c`](https://raw.githubusercontent.com/postgres/postgres/REL_16_STABLE/src/backend/utils/activity/backend_status.c), [`pgstatfuncs.c`](https://raw.githubusercontent.com/postgres/postgres/REL_16_STABLE/src/backend/utils/adt/pgstatfuncs.c)). So `idle` means the setting was on at that backend's last report. If it were turned off afterwards while the backend ran nothing, the old `idle` stays and no new transaction exists. **That `idle` implies an enabled setting is `INFERRED` from the source, and is stated as such.**

Limits: the functions handling the bind and execute steps of the extended protocol were **not** read (the parse step reports `active`); the source was read on the branch, not on the minor version of a target, so the run records `server_version`; no target exists yet (open point f), so both parts are **NOT RUN**.

**Consequence as the draft stands:** until a PostgreSQL 16 target exists and part (a) has passed on it, condition 1 is not met and L3 cannot be achieved. How a run is then classified follows §5.1.2 (decision 57).

EXTERNAL SOURCE: from PostgreSQL 16 documentation: `track_activities` is on by default; only superusers and users with the `SET` privilege can change it; a backend in which it is disabled is reported with `state` = `disabled` ([runtime statistics](https://www.postgresql.org/docs/16/runtime-config-statistics.html), [monitoring](https://www.postgresql.org/docs/16/monitoring-stats.html)). The PostgreSQL documentation is **not** evidence of verification. The verification is the two parts of decision 54, as refined by decisions 55 and 56; both are **NOT RUN**. Nothing here was run.

#### 5.1.2 K1a: the chain L1–L3, the comparison, evidence levels and classification (decisions 35, 36, 38–42, 44, 45, 47–48, 50, 52–66)

**The three observations (decision 38).** Each is **Q-RESULT** (§4), filtered by `tenant_id` and `export_item_id`, read through the **admin pool** (`k1a.repro.ts` line 27), a connection that is none of A's, B's or S's.

| Link | What is read | When | Connection | Level |
|---|---|---|---|---|
| L1 | the state before B processes | after the P2 `UPDATE`, **before B's call starts**, while A waits on S | admin pool | can become `VERIFIED (run)` when its five fields, query and moment are recorded. **NOT RUN** |
| L2 | **X** | after B's call has ended, **while A is still waiting on S**: S not rolled back; the K1a-P3 check follows (§5.1.1) | admin pool | the same condition. **NOT RUN** |
| L3 | **Y** | after P4 (S's `ROLLBACK` returned, A's call ended) **and** after Q-POOL has met all its criteria (§5.1.1); all five compared fields are then read | admin pool | the same condition. A's call having returned is not enough. **NOT RUN** |

A link is **complete** when it records **all five compared fields**, with the query used (tenant and export item filter, admin connection) and its moment. A link whose query or timing condition is not recorded in full does not qualify. A query that returns no row is a missing observation.

**The three metadata fields are not a condition (decision 48).** `updated_at`, `lease_until` and `attempts` are recorded in addition. Their absence does **not** by itself make L1, L2 or L3 incomplete or invalid; the report names each missing field and guesses nothing about its value. **A missing compared field** needed for a comparison means that the comparison cannot be made: `NO R RESULT` (step 2). Metadata enters neither the condition for X to be a result of B nor the question whether Y differs from X.

**The comparison (decision 41).**

| | Fields |
|---|---|
| **Compared** | `status`, `waybill`, `cod_accepted`, `last_error_code`, `exception_code` |
| Recorded only, never compared | `updated_at`, `lease_until`, `attempts` |

- Two readings **differ** when at least one of the five compared fields differs.
- No other field enters the comparison.

**How one field is compared (decision 47).** The same rule applies to **X against L1** and to **Y against X**.

| One side | Other side | Result |
|---|---|---|
| `NULL` | `NULL` | the same |
| `NULL` | empty string | **different** |
| `NULL` | a value | **different** |
| empty string | empty string | the same |
| a value | an equal value | the same |
| a value | a different value | **different** |

- `NULL` is never turned into an empty string, and an empty string never into `NULL`. The printed readings must keep them apart.
- No comparison whose answer for `NULL` is *unknown* is used unhandled: in SQL that means `IS DISTINCT FROM`, not `=` or `<>`; a reading compared by hand follows the table.
- That the driver returns `NULL` and an empty string as different values is library behaviour (INFERRED; NOT RUN). By the schema, `status` is never `NULL`, `exception_code` cannot be an empty string and `cod_accepted` is numeric (VERIFIED (static), `0027`).
- `cod_accepted` is `numeric(19,0)` and is read as text; it is never converted to a floating-point number.

**When X counts as a result recorded by B (decision 42).** Only if **at least one of the five compared fields of L2 differs from L1**. If all five are equal, B has not been shown to have recorded a result, whether or not the row exists: the run is `NO R RESULT`, and a later difference between Y and X may not be used to conclude `REPRODUCED`. This is a rule for the report writer when classifying evidence. It is **not an assertion**, and no test classifies a run with it.

**What the code does today (VERIFIED static; a change is planned, §9).** The only query of the row is `rowState` (`k1a.repro.ts` 58–62): it reads `status`, `waybill`, `attempts`, `last_error_code` and a derived `lease_active`; it does **not** read `cod_accepted`, `exception_code`, `updated_at` or `lease_until`, and it filters by `export_item_id` only. The test's own comparison uses `status` alone (line 100). None of this meets decisions 41, 42 and 48, or the editorial instruction that was row 43. Q-RESULT has not been executed.

**Who wrote X and Y.** The levels below are what a run can give. **No such run exists**: the `f0bbd21` series did not read all five fields and did not check that A still waited, so nothing here is `VERIFIED (run)` today.

| Claim | Level | Ground |
|---|---|---|
| A result exists (X, Y) | `VERIFIED (run)` once read; **NOT RUN** today | the query, at the time of the query only |
| B's transaction created X | **`INFERRED`** | order of execution and the code at the commit under test |
| A's transaction created Y | **`INFERRED`** | order of execution and the code at the commit under test |
| The persisted result changed from X to Y | `VERIFIED (run)` once L2 and L3 are read; **NOT RUN** today | L2 and L3 |
| "A wrote over B's result" | rests on L1–L3; **the attribution to A and B is `INFERRED`** | decision 38 |

- **The report states that the attribution of the writers is an inference.** It is never described as `VERIFIED`.
- Direct identification of a worker is **not** required to accept the chain L1–L3.
- The final state alone concludes nothing (decision 35).

**Classification of a K1a run (decision 45).** The steps are applied **in this order**; the first that applies decides. No other label exists.

| Step | Question | If so |
|---|---|---|
| 1 | Is the run not valid: a required synchronisation point (P1, P2, K1a-P3, P4) not reached (for P4: S's `ROLLBACK` not issued or not returned, or A's call not ended), the run not carried out according to procedure (including: a Q-TA check, which for this purpose includes the `PGOPTIONS` check, left out because a required procedure was not followed; Q-POOL not made in the required sequence, which includes Q-POOL made more than once for any reason), a harness or environment failure under `TEST_STRATEGY.md` §6.3 (one that stops or breaks the planned sequence, including loss of the server or of the admin connection, or a fault of the test code outside the query itself), `server_version` of the target not verified or not PostgreSQL 16 (major version 16, any minor) (decisions 65, 66), a query or event on which a synchronisation point or the set-up rests not verified (decision 64), or a contradiction that takes away its validity (decisions 39, 57, 59–61, 64–66)? | **`INVALID RUN`** |
| 2 | The run is valid, but does any of the following apply? (i) A required observation L1, L2 or L3 is missing (including a compared field), is not recorded in full, or is refuted so that it can no longer be relied on (decision 39). (ii) A Q-RESULT reading at L1, L2 or L3 failed. (iii) L3 is not achieved because Y cannot be read, or because a Q-TA check (including the `PGOPTIONS` check) or Q-POOL was made but the query failed (an error that is caught and recorded while the planned sequence continues to its end), could not be read or gave no valid result, because part (a) was validly checked and a condition does not hold, or because Q-POOL was read validly and a criterion is not met (including the backend seen at P1 being absent). (iv) Other required result evidence failed. This applies in an otherwise valid run whether or not L3 is achieved, as decision 64, item (2), states; it is not reached where step 1 has already given `INVALID RUN`. Missing metadata, or missing only the carrier-commit or S-rollback evidence, is not such a case. Ground: §5.1.1 and decisions 50, 53, 57, 59, 60 and 62–64 | **`NO R RESULT`** |
| 3 | L1–L3 are complete, but does L2 equal L1 in all five compared fields, so that B is not shown to have recorded a result (decision 42)? | **`NO R RESULT`** |
| 4a | L1–L3 are complete, X is a result of B, and **Y differs from X** in at least one of the five compared fields? | **`REPRODUCED`**, with the attribution to A and B stated as `INFERRED` |
| 4b | The same, and **Y does not differ from X** in any of the five? | **`NOT REPRODUCED`** |

**Boundary between `INVALID RUN` and `NO R RESULT`, and failed queries that change no classification (decisions 53, 57, 59–66).** The priority is that of `TEST_STRATEGY.md` §6.3 and decision 45: step 1 is applied first. In this table a "Q-TA check" includes the `PGOPTIONS` check (decision 59).

| Situation | Classification |
|---|---|
| P4 not reached: S's `ROLLBACK` was not issued or did not return, or A's call did not end | `INVALID RUN` (step 1) |
| A Q-TA check left out because a required procedure was not followed | `INVALID RUN` (step 1) |
| Q-POOL not made in the required sequence, including Q-POOL made more than once for any reason; every reading made is printed (decision 61) | `INVALID RUN` (step 1) |
| Any other independent breach of procedure that takes away the validity of the run | `INVALID RUN` (step 1) |
| A harness or environment failure, also where it shows at a Q-TA check or at Q-POOL: one that stops or breaks the planned sequence, including loss of the server or of the admin connection, or a fault of the test code outside the query itself (decision 60) | `INVALID RUN` (step 1) |
| `server_version` of the target not verified, or read and not PostgreSQL 16 (major version 16, any minor) (decisions 65, 66) | `INVALID RUN` (step 1) |
| A failed query on which a synchronisation point or the set-up rests, here P1, P2, K1a-P3 and the set-up; it is never treated as supporting (decisions 64, 65) | `INVALID RUN` (step 1) |
| Run otherwise valid: a Q-TA check or Q-POOL was made but the query failed (an error of that query, caught and recorded while the planned sequence continues to its end, decision 60), could not be read or gave no valid result | `NO R RESULT` (step 2) |
| Run otherwise valid: part (a) validly checked and a condition does not hold. This failure of a target configuration condition does not, by itself, make the run an invalid harness or environment run under §6.3; any independent procedural, harness or environment failure remains subject to step 1 (decision 62) | `NO R RESULT` (step 2) |
| Run otherwise valid: Q-POOL read validly and a criterion is not met, including the backend seen at P1 being absent. Not retried into a pass | `NO R RESULT` (step 2) |
| Run otherwise valid: a Q-RESULT query failed at L1, L2 or L3, caught and recorded while the sequence continues; the reading is not repeated (decision 63) | `NO R RESULT` (step 2) |
| P4 reached, but Y cannot be read | `NO R RESULT` (step 2) |
| Run otherwise valid: other required result evidence failed, whether or not L3 is achieved (decision 64, item (2)) | `NO R RESULT` (step 2) |
| A failed supporting query (Q-AUDITBASE, Q-AUDITROW, Q-SIM, Q-SIMS): recorded as missing (decision 64) | classification not changed |
| A failed invariant query (Q-AUDIT, the count of `SUCCEEDED` rows, Q-SIM where it measures the invariant of §6): `not measured`, never "holds" (decision 64) | classification not changed |

- P4 shows neither that A committed nor that S rolled back.
- The absence of independent evidence of a commit does **not** by itself mean that P4 failed.
- A's call having returned is never the only evidence for L3.
- Y differing from X is not a condition for verifying that A has finished.
- The comparison of the five fields and the classification of steps 3, 4a and 4b are unchanged.

**Step 5, supporting evidence.** The audit events at B1 and B2, the simulator orders, the call counters and what each call returned are **supporting evidence**, recorded as planned in §4.1 and §7. They are **not conditions** of L1–L3 (decisions 38, 44), and the values that §7 expects for X and Y are not conditions either. A contradiction in supporting evidence does **not by itself change the result of step 4**.

**What a contradiction means (decisions 39, 44).**

- A contradiction in **what B's call returned** or in an **audit event does not by itself refute L1–L3**.
- It **weakens, or does not allow a firm conclusion about, the actor or source of a write**. The report records the contradiction — which observation, what it shows, what it disagrees with — and states that limit on the attribution.
- The report keeps apart what is **`VERIFIED (run)`** by the independent queries of that run (the values of L1, X and Y, and that they differ or not) from what is only **`INFERRED`** from the order of execution and the code (that B wrote X and that A wrote Y).
- Only a contradiction that takes away the validity of the run, or refutes a required observation, falls under steps 1 and 2 (decision 39). A supporting observation that is merely absent is not a contradiction and is not a condition.
- **Simulator call counts and the number of simulator orders (decision 52):** a contradiction in them **does not by itself refute L1–L3**. It affects the classification only where it **directly** refutes a required observation, a condition of the run's validity, or the independent evidence that has been laid down. Where it only weakens the inference about the actor or source of a write, the limit of that inference is recorded and the K1a result is not changed.

### 5.2 Wait-for graphs of K4–K6, read from the code at `f0bbd21`

**How to read.** S is the same kind of actor everywhere: the controller `Session`, its own `pg.Client` on the admin URL, `BEGIN`, always `ROLLBACK`. T1 and T2 are each one database transaction of one use case, in their own application pool (`inTenant`).

- **P1** is the edge from the first transaction to S. **It is not part of the cycle**; it only parks the first transaction.
- **E1** is the edge from the second transaction to the first. It is what **P2** observes. It is the first edge of the cycle.
- **E2** is the edge from the first transaction back to the second. **It belongs to neither P1 nor P2.** It can only form after S rolls back, during K46-P3, and **no synchronisation point observes it**.

**Classes.** "Holder takes it" and "Waiter asks for it": **VERIFIED (static)** — the statement is on the path of that use case, in that order, in the file and line given (file paths under `apps/api/src/modules`). "Block": whether the second request conflicts with the first follows PostgreSQL locking rules and is **INFERRED** in every row (row lock from `FOR UPDATE` and `UPDATE`; `FOR KEY SHARE` of a foreign-key check against `FOR UPDATE`; wait of a unique insert on the inserting transaction; transaction-level advisory lock of the audit trigger, `0006`). **No edge is VERIFIED by observation here.** The graphs were derived from the code; the statements and `detail` texts of the `f0bbd21` series were used only afterwards as a comparison, and show no contradiction.

#### K4a — T2 `UpdateOrder` B (first), T1 `ImportComments` (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment summary row of B | S: `SELECT … FOR UPDATE` | T2: `saveSummary` (`orders` use-cases 24) | INFERRED |
| **E1** = P2 | T1 → T2 | order row B | T2: `lockForChange` (use-cases 140) | T1, second comment: `ensureLiveDraft` → `FOR UPDATE` (`order-service.ts` 176) | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock of the tenant | T1, first comment: `order.item_added` (`comment-processor.ts` 96), held to commit | T2: `order.updated` (use-cases 27) | INFERRED |

- **Cycle:** T1 → T2 → T1 (E1, E2).
- **Needs:** the first comment (a1) writes audit before the second asks for B. Comments are processed in platform-time order (INFERRED from the clock of the test)

#### K4b1 — T2 `AddOrderItem` on order C (first), T1 `ImportComments` (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment summary row of C | S | T2: `saveSummary` (use-cases 24) | INFERRED |
| **E1** = P2 | T1 → T2 | variant row V | T2: `takeStock` `UPDATE product_variants` (`order-service.ts` 194, from use-cases 167) | T1, second comment: `takeStock` on V (`comment-processor.ts` 92) | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1, first comment (a1, variant X): `comment-processor.ts` 96 | T2: `order.item_added` (use-cases 27) | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** a1 is processed first and writes audit; a2 already has a draft, so no earlier lock stops T1; T2 has written no audit before P1

#### K4b2 — T2 `ImportComments` on another live (first), T1 `ImportComments` (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment summary row of the draft of a3 | S | T2: `orders.refresh` (`comment-processor.ts` 94) | INFERRED |
| **E1** = P2 | T1 → T2 | variant row V | T2: `takeStock` (`comment-processor.ts` 92) | T1, second comment: `takeStock` on V | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1, first comment: `comment-processor.ts` 96 | T2: `comment-processor.ts` 96, after its refresh | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** the two imports lock different livestream rows; T2 writes no audit before its refresh (a3 is already a customer, so no `customer.created`)

#### K4c — T1 `ImportComments` (first), T2 `AddOrderItem` on order B (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T1 → S | payment summary row of A | S | T1, first comment: `orders.refresh` (`comment-processor.ts` 94) | INFERRED |
| **E1** = P2 | T2 → T1 | variant row V | T1: `takeStock` V for the first comment (`comment-processor.ts` 92) | T2: `takeStock` V (use-cases 167), after it locked B (165) | INFERRED |
| **E2** after S releases | T1 → T2 | order row B | T2: `lockForChange` (use-cases 165) | T1, second comment: `ensureLiveDraft` → `FOR UPDATE` (`order-service.ts` 176) | INFERRED |

- **Cycle:** T2 → T1 → T2. No audit lock in the cycle: T1 takes it after release, and T2 has not asked for it.
- **Needs:** the first comment is the one on V

#### K4d — T2 `RecordPayment` on B (first), T1 `ImportBankStatement` (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment summary row of B | S | T2: `refresh` (`payments` use-cases 37) | INFERRED |
| **E1** = P2 | T1 → T2 | order row B (`FOR KEY SHARE` of the foreign key) | T2: `getOrder … FOR UPDATE` (use-cases 69) | T1, line 2: `payments.insert` (`reconciliation.ts` 160) | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1, line 1: `applyPolicy` audit (`reconciliation.ts` 130) | T2: `payment.recorded` (use-cases 38) | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** line 1 takes the verify branch (`applyPolicy` returns before the audit write otherwise). The branch is VERIFIED static as a condition; that it is taken in a run is INFERRED. Line 2 finds no open payment of its amount on B, so it inserts one

#### K5a — T2 `UpdateOrder` O (first), T1 `MarkStaleVersions` (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment summary row of O | S | T2: `saveSummary` (`orders` use-cases 24) | INFERRED |
| **E1** = P2 | T1 → T2 | order row O (`FOR KEY SHARE` of the foreign key) | T2: `lockForChange` (use-cases 140) | T1: `insertItems` of the new version (`versions.ts` 79) | INFERRED; that the blocking item is the one of O is INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1: `approval.invalidated` (`approval-lifecycle.ts` 27, from `versions.ts` 177) | T2: `order.updated` (use-cases 27) | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** the stale version has an approving decision, so the audit write happens before the items are inserted

#### K5b — T2 `DecideApproval` on batch 2 (first), T1 `MarkStaleVersions` all (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | approval request row of batch 2 | S | T2: `requestForVersion … FOR UPDATE` (`approvals.ts` 119) | INFERRED |
| **E1** = P2 | T1 → T2 | batch row B2 | T2: `getBatch … FOR UPDATE` (`approvals.ts` 85; version at 86) | T1, second candidate: `getBatch` (`versions.ts` 171) | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1, while regenerating batch 1: audit of `generate` (`versions.ts` 107) | T2: decision audit (`approvals.ts` 153) | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** batch 1 comes before batch 2 in the candidates (the repository orders by `created_at, id`, `pg-export.repository.ts` 225; the test asserts that order with its own query) and is stale. Batch 1 has **no decision**, so `approval-lifecycle.ts` returns before its audit write: here the audit lock comes from `generate`, not from `approval.invalidated`

##### K5b lock order (re-read in full on 2026-11-29, after a question about P1 against E1)

**The table above lists edges, not time.** T2 takes the batch row **before** it asks for the approval request: line 85 comes before line 119 of `approvals.ts`. So T2 is parked on S (P1) **while it already holds** batch row B2, and E1 can form. The suspected order "request first, batch second" is not what the code at `f0bbd21` does.

**S** (`k5.repro.ts`): `SELECT id FROM order_approval_requests WHERE version_id = $1 FOR UPDATE` with the version of batch 2. It locks that one row and nothing of the batch or the version.

**T2 `DecideApproval`** — one transaction, `tx.inTenant` from line 81 to the end of the method.

| Order | `approvals.ts` | Statement | Lock |
|---|---|---|---|
| 1 | 83 | `getVersion` | none (plain read) |
| 2 | 85 | `getBatch(…, true)` | **batch row B2**, `FOR UPDATE` (`pg-export.repository.ts` 97) |
| 3 | 86 | `getVersion(…, true)` | version row of B2, `FOR UPDATE` (183) |
| 4 | 91–118 | policy, live hash (97), items, files | none found: plain reads, no write and no audit |
| 5 | 119 | `requestForVersion(…, true)` | approval request row of B2 → **waits on S (P1)** |
| 6 | 122–151 | after S releases: decision, items, version status (149), request closed (151) | rows of B2 that T2 holds or creates |
| 7 | 153 | audit `approval.decided` | audit advisory lock → **waits on T1 (E2)** |

**T1 `MarkStaleVersions({all: true})`** — one transaction, `tx.inTenant` from `versions.ts` line 163; `generate` and `versionLeaving` receive the same `tx`.

| Order | Location | Statement | Lock |
|---|---|---|---|
| 1 | `versions.ts` 168 | `liveCurrentVersions` | none (plain read) |
| 2 | 171, 172 | batch 1 and its current version, `FOR UPDATE` | batch row B1, version row |
| 3 | 175–176 | version `STALE`, event | rows of B1 |
| 4 | 177 → `approval-lifecycle.ts` 22–25 | request of **batch 1** `FOR UPDATE`, closed; no decision → returns at 25 | request row of B1. **No audit write here** |
| 5 | 180 → `versions.ts` 68, 79 | new version and its items | new rows; key share on the orders of batch 1 (foreign key, INFERRED) |
| 6 | 99–103 | previous version `SUPERSEDED`; `versionLeaving` again | rows of B1; no decision |
| 7 | 106 | current version of batch 1 | row B1 |
| 8 | 107 | audit `export.version_generated` | **audit advisory lock**, held to commit |
| 9 | 171, second candidate | `getBatch(B2, true)` | batch row B2 → **waits on T2 (E1, observed by P2)** |

**Transaction boundary (VERIFIED static).** `inTenant` runs `BEGIN`, the callback and `COMMIT` on one pooled client (`shared/infrastructure/db/db.ts` 59–73), and the query helpers use the client of the `tx` they are given. No nested `inTenant` was found in the snapshot builder, and the policy reader reads through the same `tx`. The key loading of `inTenant` runs before `BEGIN`.

**Conclusion of the re-reading.** The graph of K5b stands: T1 → T2 on batch row B2, T2 → T1 on the audit lock. No edge was added, removed or replaced, and the hypothesis is unchanged. The classes do not change either: where and in which order each lock is requested is VERIFIED (static); that each request blocks is INFERRED; E2 has not been observed. The reading did not use the results of the `f0bbd21` series to decide the order.

#### K6b — T1 `ImportComments` [D, C] (first), T2 `ResolveReviewItem` C (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T1 → S | comment row D | S: `SELECT … FOR UPDATE` | T1: `findComment … FOR UPDATE` after the insert of D conflicts (`comment-processor.ts` 45–47) | INFERRED |
| **E1** = P2 | T2 → T1 | livestream row | T1: `getLivestream … FOR UPDATE` (`live` use-cases 188) | T2: `getLivestream` (use-cases 341), after it locked comment C (336) | INFERRED |
| **E2** after S releases | T1 → T2 | comment row C | T2: `getComment … FOR UPDATE` (use-cases 336) | T1: `findComment` for C (`comment-processor.ts` 47) | INFERRED |

- **Cycle:** T2 → T1 → T2. No audit lock in the cycle.
- **Needs:** inserting an existing C with `ON CONFLICT DO NOTHING` returns without waiting while T2 only holds a row lock on it (INFERRED)

#### K6c — T1 `ImportBankStatement` (first), T2 `ConsolidateLivestream` manual (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T1 → S | unique key `(tenant, line_key)` of line 2 | S: uncommitted insert | T1: `insertItem` for line 2 (`reconciliation.ts` 72) | INFERRED |
| **E1** = P2 | T2 → T1 | order row hi (`FOR KEY SHARE` of T1) | T1, line 1: `payments.insert` for hi (`reconciliation.ts` 160) | T2: `getOrder … FOR UPDATE`, second in sorted order (`consolidation.ts` 100) | INFERRED |
| **E2** after S releases | T1 → T2 | order row lo | T2: `getOrder … FOR UPDATE`, first in sorted order (`consolidation.ts` 100) | T1, line 2 after S rolls back: `payments.insert` for lo (160) | INFERRED |

- **Cycle:** T2 → T1 → T2. No audit lock in the cycle: the default policy has `autoMatchExactReference` false, so `applyPolicy` is not called.
- **Needs:** both order lines change in reallocation, so both orders are locked (INFERRED from the set-up); JavaScript sort order of the ids equals the `ORDER BY` the test uses to name lo and hi (INFERRED). Which order each waiting statement names is INFERRED

#### K6d — T2 imports file 2 (first), T1 imports file 1 (second)

| Edge | Waiter → holder | Resource | Holder takes it | Waiter asks for it | Block |
|---|---|---|---|---|---|
| P1 (not in the cycle) | T2 → S | payment row Q (`FOR KEY SHARE` of the foreign key) | S: `SELECT … FOR UPDATE` | T2, line 2: `setMatch` with `transaction_id` = Q (`reconciliation.ts` 78) | INFERRED |
| **E1** = P2 | T1 → T2 | unique key of line Y | T2, its line 1: `insertItem` Y, uncommitted (72) | T1, its line 2: `insertItem` Y (72) | INFERRED |
| **E2** after S releases | T2 → T1 | audit advisory lock | T1, its line 1 (P): `applyPolicy` audit (130) | T2: after the wait on S ends, `applyPolicy` for Q: lock Q (110), then audit (130) | INFERRED |

- **Cycle:** T1 → T2 → T1.
- **Needs:** both files take the verify branch for their referenced line (INFERRED at run time)

#### Evidence to collect in an R run (proposed, not adopted: decision 74)

| Missing today | How it could be observed | Limit |
|---|---|---|
| The row each E1 and P1 waiter is blocked on | while both are waiting: read `pg_locks` for the two PIDs (`locktype`, `relation`, `page`, `tuple`, `transactionid`, `granted`); where a `tuple` lock is listed, read the `id` of that `ctid` in that table | read-only. That a first row-lock waiter holds a `tuple` lock, and that the `ctid` still names the same row, are INFERRED. Not available for unique-key or advisory waits |
| The advisory lock of an E2 being the audit lock | **required:** record the audit key numbers of the tenant (Q-AUDITKEY) and compare them with the numeric lock id printed in `detail` | without that comparison the lock is not verified and E2 is not claimed as confirmed (§2.1). The helper's `auditLock` query by itself is **not** treated as evidence of which lock `detail` names or of who holds it |
| **E2 by polling** (supplementary: `detail` already counts, §2.1) | poll `pg_stat_activity`, `pg_blocking_pids` and `pg_locks` after S rolls back and before the deadlock is detected; print `SHOW deadlock_timeout` | the window is short (about the deadlock timeout, server default, INFERRED) and may be missed. A miss is recorded as a limit; it changes no classification when `detail` is enough |
| Which transaction an id "transaction N" of `detail` is | read the granted `transactionid` locks before S releases | the two PIDs of `detail` already name them |

These are observations only, none of them a synchronisation point, and none required for classification (§2.1). The row look-ups would raise the level of proof about particular rows; without them that identity stays unverified. If a graph above turns out wrong in a run, that is reported as such; the hypothesis is not rewritten to fit the run.

**No scenario has an edge that could not be located in the code.** What reading the code cannot give: that each block happens (INFERRED), the runtime branches listed under "Needs", the identity of a row where a waiting statement does not show its parameters, and any observation of E2 (in a run, `detail` serves for that, §2.1).

## 6. Invariants (each recorded holds / violated / not measured)

| ID | Invariant | Query | Value before | Value after |
|---|---|---|---|---|
| all | I-AUDIT: chain verifies, with at least one event | Q-AUDIT | `ok`, events, head | `ok`, events, head |
| K4a, K4b1, K4b2, K4c, K6b, K6c | I-STOCK: sellable + reserved unchanged, sellable >= 0 | `stock()` below | sellable, reserved | sellable, reserved |
| K4a–K4c | at most one order line per comment | `itemsPerComment` below | 0 for new comments | <= 1 |
| K5b | at most one decision on B2 | `SELECT count(*) FROM approval_decisions WHERE tenant_id=$1 AND export_version_id=$2` | 0 | <= 1 |
| K6b | at most one order line for C | `SELECT count(*) FROM order_items WHERE tenant_id=$1 AND source_comment_id=$2` | 0 | <= 1 |
| K6c | rows of S never committed | `SELECT count(*) FROM reconciliation_runs WHERE tenant_id=$1 AND filename='TEST-S.csv'` | 0 | 0 |
| K6d | at most one row with the key of line Y | `SELECT count(*) FROM reconciliation_items WHERE tenant_id=$1 AND line_key=$2` | 0 | <= 1 |
| K1a | one simulator order for the code; at most one SUCCEEDED row for the item | Q-SIM; `SELECT count(*) FROM carrier_batch_results WHERE tenant_id=$1 AND export_item_id=$2 AND status='SUCCEEDED'` | 0; 0 | 1; <= 1 |

K4d and K5a have no invariant of their own besides I-AUDIT. Adding one is a choice for the founder, not needed by §6.4.

```sql
-- stock()          ($1 tenant id, $2 variant id)   variant and reservations filtered by tenant
SELECT v.sellable_qty AS sellable,
       coalesce((SELECT sum(r.quantity) FROM stock_reservations r
                  WHERE r.tenant_id = $1 AND r.variant_id = v.id AND r.status = 'RESERVED'), 0)::text AS reserved
  FROM product_variants v WHERE v.tenant_id = $1 AND v.id = $2;

-- itemsPerComment  ($1 tenant id, $2 text[]: platform_comment_id)
-- an empty result means the comments are not stored for this tenant
SELECT lc.platform_comment_id, count(oi.id)::text AS n
  FROM live_comments lc
  LEFT JOIN order_items oi ON oi.tenant_id = lc.tenant_id AND oi.source_comment_id = lc.id::text
 WHERE lc.tenant_id = $1 AND lc.platform_comment_id = ANY($2)
 GROUP BY 1 ORDER BY 1;
```

Both differ from the code at `f0bbd21`: `stock()` in `concurrency.ts` takes only a variant id and filters neither table by tenant; `itemsPerComment` in `k4.repro.ts` filters neither table by tenant and does not bind `order_items` to the tenant of the comment. The evidence of the `f0bbd21` series was produced with the unfiltered queries. Verified statically only; not executed.

## 7. Business state: queries, R results, and desired business outcome

Two different things, kept in different columns:

- **R result.** What an R run looks for and what was seen. For K4–K6, `REPRODUCED` is decided by §2.1 and §3: one transaction with `40P01`, the other committed as verified by query (§9.3), and evidence matching the predicted cycle. It is classified by hand (§2.2). **An R run is not expected to let both transactions succeed**, and no retry is added or assumed. For K1a it is the overwrite of §5, classified by §5.1.2.
- **Desired business outcome.** What the product should do (§6.1). It is **not a criterion of R**. It would have to be declared before any C (§6.2), and only the founder decides it. Every sentence in that column is **the drafter's proposal, not a Founder Decision**, or is marked **PENDING FOUNDER DECISION** (§7.1).

"Observed" is the `f0bbd21` series: internal, **not accepted**, on 19.0 (inferred), kept only for comparison. One run each.

| ID | Queries before and after | R: predicted (hypothesis) | R: observed on `f0bbd21` | Desired business outcome |
|---|---|---|---|---|
| K4a | Q-COMMENTS(batch), Q-ITEMS(A, B), Q-ORDER(A, B) | one `40P01`; the victim's writes absent | T1 `40P01`; batch not stored; note of B saved | **PENDING FOUNDER DECISION** (§7.1) |
| K4b1 | Q-COMMENTS(batch), Q-ITEMS(C and drafts), Q-ORDER(C) | same rule | T1 `40P01`; batch not stored; V 20/0 → 19/1 | proposal: batch processed; item added to C |
| K4b2 | Q-COMMENTS(both batches), Q-ITEMS(drafts) | same rule | T1 `40P01`; first batch not stored; V 19/1 → 18/2 | proposal: both batches processed |
| K4c | Q-COMMENTS(batch), Q-ITEMS(A, B), Q-ORDER(A, B) | same rule | T2 `40P01`; one line per new comment; V 20/0 → 19/1 | **PENDING FOUNDER DECISION** (§7.1) |
| K4d | Q-PAY(A, B), Q-RECON(file) | same rule | T1 `40P01`; no import run; P pending; payment on B stored | **PENDING FOUNDER DECISION** (§7.1) |
| K5a | Q-ORDER(O, unpaid), Q-DRIFT(version), Q-REQ(version), version state, versions of the batch | if T1 is the victim: version stays `PARTIALLY_APPROVED`, no invalidation | T1 `40P01`; `PARTIALLY_APPROVED`, 0 invalidations | proposal: edit of O saved; changed version no longer current, its approval invalidated |
| K5b | Q-DRIFT(B1, B2), Q-REQ(B1, B2), version states, versions of both batches, Q-DEC (version of B2) | if T1 is the victim: B1 stays `PENDING_APPROVAL` | T1 `40P01`; B1 `PENDING_APPROVAL`, B2 `APPROVED` | proposal: B1 no longer current; decision on B2 recorded |
| K6b | Q-COMMENTS(D, C), Q-REVIEW(C), Q-ITEMS(orders of the live) | if T2 is the victim: C `NEEDS_REVIEW`, review open, no line | T2 `40P01`; C `NEEDS_REVIEW`, review open, no line | **PENDING FOUNDER DECISION** (§7.1) |
| K6c | Q-ORDER, Q-ITEMS(lo, hi), Q-PAY(lo, hi), Q-RECON(file), Q-CONS | the victim's writes absent | T2 `40P01`; import stored; no consolidation run | proposal: statement recorded and consolidation completed |
| K6d | Q-PAY(P's and Q's orders), Q-RECON(both files), with P and Q ids printed | the victim's file absent | T1 `40P01`; only file 2 stored; one payment verified, one pending | proposal: both files recorded; line Y once |
| K1a | Q-RESULT at L1, L2, L3; the row at each point; Q-SIM before S, after B's call and before the K1a-P3 check, at the end; audit events at B1 and B2 (§4.1); Q-ACT at P1 and, after B1, for K1a-P3 (§5.1.1); Q-SIMS; Q-TA1–Q-TA4 after set-up and before S opens; Q-POOL once, after P4 and before L3; `SERVER`, Q-AUDIT, Q-AUDITBASE and the `PGOPTIONS` check; the count of `SUCCEEDED` rows for the item before S opens and at the end (§6) | persisted result X read while A waits (expected `FAILED_RETRYABLE`), then Y after P4 and Q-POOL (expected `SUCCEEDED`); L1–L3 of §5.1.2; writers `INFERRED` | `FAILED_RETRYABLE`, then `SUCCEEDED`; one simulator order | **PENDING FOUNDER DECISION** (§7.1) |

### 7.1 Outcomes that need a business decision — **PENDING FOUNDER DECISION**

No option below is chosen or recommended by this draft. "Code today" is a static reading, not an observation. "Measured invariant" means an entry of §6 with a query; "objective" means something nobody has yet defined how to measure, and **nothing says it was verified**. "No `40P01`" is a criterion of C for deadlock scenarios (§6.6), not an invariant and not an R expectation.

| ID | Measured invariants (§6) | Objective, not measured | Code today (VERIFIED static unless marked) | Question for the founder |
|---|---|---|---|---|
| K4a | I-AUDIT; I-STOCK; at most one line per comment | — | `UpdateOrder` takes the order through `lockForChange`, which compares the caller's version after locking and refuses with `VERSION_CONFLICT`. Comment processing raises the version of the order it adds a line to (`comment-processor.ts` 93; repository `version = version + 1`). So **if the import commits first, the note edit can be refused with `VERSION_CONFLICT`** | If the import commits first, is a `VERSION_CONFLICT` refusal of the note edit the expected result, or must the note be saved? If the edit comes first, must both succeed? |
| K4c | I-AUDIT; I-STOCK; at most one line per comment | — | `AddOrderItem` uses the same `lockForChange`; the import raises the version of B as above. So the item add can be refused with `VERSION_CONFLICT` if the import commits first | If the import commits first, is a `VERSION_CONFLICT` refusal of the item add the expected result, or must the item be added? If the item add comes first, must both succeed? |
| K4d | I-AUDIT only | "no payment lost or counted twice" | R-08 (recorded in ADR-016, which stays Proposed): the statement import locks the orders concerned, by ascending `order_id`, before it records or verifies a payment. Not built. `RecordPayment` refuses a `CANCELLED` order; no version check was seen in the lines read | Must both the statement import and the manual payment succeed? Should line 2 still be matched and verified automatically when another payment is recorded on the same order at the same time? What exactly counts as a payment lost or counted twice, and should it become a measured invariant? |
| K6b | I-AUDIT; I-STOCK; at most one line for C | — | `ResolveReviewItem` refuses with `REVIEW_ALREADY_CLOSED` when the item is not open. OPEN-10 concerns snapshots and decisions, not this race | Must the resolution succeed while the same comment is imported again, or is a designed refusal acceptable? Must the repeated import succeed? |
| K1a | I-AUDIT; one simulator order for the code; at most one `SUCCEEDED` row for the item | — | `record()` updates by id with no lease or owner check (TF-1). ADR-016 lists the fencing counter and the lease check as **proposals, not decided**, and says there that which status the row takes after a late success is a founder decision | Must a write by a worker whose lease expired be refused? How is a late success kept, and what status does the row take? May the row be `FAILED_RETRYABLE` on an absent lookup while another call is still in flight? |

**K4d, "no payment lost or counted twice": an objective, not a measured invariant.** No definition says which payments or statement lines must exist after which outcome, and no query of §4 or §6 checks totals or duplicates. Q-PAY and Q-RECON only list rows of two orders and of one file. In the observed R run the statement transaction was rolled back, so its lines were not stored at all; whether that is a "loss" depends on the missing definition. **Not verified.**

For K1a, Y-1 and E-1 to E-5 of ADR-016 set conditions on an `ABSENT` determination. This draft does not assess whether the simulator's lookup in K1a meets them.

## 8. What is OBSERVED (old series), INFERRED, MISSING today

| ID | OBSERVED (old series) | INFERRED | MISSING |
|---|---|---|---|
| all K4–K6 | PIDs, blocking PIDs, waiting statements (cut at 200 characters), SQLSTATE, `detail`, outcomes, audit chain **after** | locked row and lock mode; that the advisory lock in `detail` is the audit lock; transaction name per PID (not printed with the waits; for K4c, K6b and K6c nothing printed it) | audit **before**; server version in a log |
| K4a | new comments absent; notes of B committed; stock conserved | — | comments before; items of A, B |
| K4b1, K4b2 | new comments absent; stock of V | that T2 added its line | items of T2's order; comments before |
| K4c | one line per new comment; stock | that T2 added nothing | items of B; comments before |
| K4d | P pending; no import run; payment on B present | line 1 had been verified inside the rolled-back transaction (**stays inferred**) | runs and lines before |
| K5a | version state and invalidation count | order data differed from the snapshot hash | order notes; drift |
| K5b | states of B1 and B2; one decision on B2 | B1's data differed, B2's did not | drift; requests |
| K6b | comment, review, line count after | — | the same before |
| K6c | items unchanged; payments pending; no S row | the second wait of T1 (seen only in `detail`); which order T2 waits for (**both stay inferred**) | payments, runs before |
| K6d | one run (file 2); one VERIFIED, one PENDING; line Y once | the verified payment is Q | P and Q ids; lines before |
| K1a | rows at four points (without `cod_accepted`, `exception_code`); calls; one simulator order at the end | which worker wrote which audit event (the schema cannot say, §4.2); that B took the lease in the run (the code path does, §5.1) | simulator count before S opens, and after B's call and before the K1a-P3 check; that A still waited when B recorded |

For every K4–K6 scenario, the second edge of the cycle (E2 of §5.2) has **not been observed** waiting; it appears only inside the PostgreSQL `detail`. Under §2.1 `detail` counts as evidence of E2 in new runs; this changes nothing about the status of the `f0bbd21` series.

Not covered by any evidence: anything after a fix; frequency; other TF-1 variants; `ApplyAiReview` branch of CONS-1e; duplicate waybill after a resend; PostgreSQL 16.

## 9. Changes needed before a run (editing approved: decision 69)

1. `apps/api/test/support/concurrency.ts`: print `SERVER` from `assertTemporaryDatabase`; Q-AUDIT with `first_bad_seq` and `head_hash`; transaction name in `firstWait` and `secondWait`; `xact_start` and `query_start` in `activity()`; `stock()` with the tenant filters of §6 (its signature changes, so every caller in `k4` and `k6` changes); print Q-AUDITKEY; add Q-POOL (§4): every backend of one exact application name, with `state` and `xact_start`, read once and printed; add Q-TA1 to Q-TA4 (§4), run after set-up and before S opens, and print whether `PGOPTIONS` is set, never its value (decision 54, §5.1.1); capture `where` as well as `detail` (today `track` keeps `code`, `detail` and a shortened `message`); **remove the automatic labels** (`R REPRODUCED`, `INCONCLUSIVE`) from `runCycle`, the waits and the time-outs, keeping a plain statement of what was observed and **keeping the failures they raise** when P1, P2 or settling is not reached (§2.2); return and print the observation data of §9.2, **also when a point is not reached**. Errors of a Q-TA check, of the `PGOPTIONS` check and of Q-POOL are caught and printed with SQLSTATE and message; the planned sequence continues, and no assertion on them is raised before it has finished. Errors of the other queries are caught and printed by their role (decisions 64, 65, §9.3): a failed `SERVER` reading, a `server_version` that is not PostgreSQL 16 (major version 16, any minor) (decision 66) or a failed query on which a synchronisation point or the set-up rests ends in the failure of that point or of the run, with no further polling; a failed query is not repeated; no assertion treats an invariant that was `not measured` as holding.
2. `apps/api/test/concurrency/k4.repro.ts`: O2, O3, O6, O8; `itemsPerComment` with the tenant filters of §6; replace each `expect(r.verdict)` by the recording of §9.2; the commit verification of §9.3. An error of a query of §9.3, of Q-AUDITKEY or of an invariant query is caught and printed with SQLSTATE and message and the sequence continues; the failed query is not repeated; a query on which a synchronisation point or the set-up rests is not covered (§9.3); no assertion treats an invariant that was `not measured` as holding.
3. `apps/api/test/concurrency/k5.repro.ts`: O2, O3, O6, O8; replace each `expect(r.verdict)` by the recording of §9.2; the commit verification of §9.3 (Q-VER, Q-DEC). An error of a query of §9.3, of Q-AUDITKEY or of an invariant query is caught and printed with SQLSTATE and message and the sequence continues; the failed query is not repeated; a query on which a synchronisation point or the set-up rests is not covered (§9.3); no assertion treats an invariant that was `not measured` as holding.
4. `apps/api/test/concurrency/k6.repro.ts`: O2, O3, O6 (P and Q ids), O8; replace each `expect(r.verdict)` by the recording of §9.2; the commit verification of §9.3. An error of a query of §9.3, of Q-AUDITKEY or of an invariant query is caught and printed with SQLSTATE and message and the sequence continues; the failed query is not repeated; a query on which a synchronisation point or the set-up rests is not covered (§9.3); no assertion treats an invariant that was `not measured` as holding.
5. `apps/api/test/concurrency/k1a.repro.ts`: Q-TA1–Q-TA4 and the `PGOPTIONS` check after set-up and before S opens (decision 56); O2, O3, intermediate observations of §7, Q-AUDITBASE and Q-AUDITROW at the points of §4.1; the K1a-P3 check and the commit verification of §5.1.1 (Q-ACT, Q-SIM, Q-SIMS); the reads L1, L2 and L3 of §5.1.2 with Q-RESULT and their timing recorded, and before L3 the single Q-POOL reading of §5.1.1 with `A_pid` from P1 (A's call having returned is not enough), in place of today's `rowState` columns for these reads (the P1 assertions on the row stay); no assertion classifies the run; **no assertion that the row left `REQUESTING`**; remove only what labels the run (§9.1). Errors of a Q-TA check, of the `PGOPTIONS` check and of Q-POOL are caught and printed with SQLSTATE and message; the planned sequence continues, and no assertion on them is raised before it has finished. Errors of the Q-RESULT readings and of supporting and invariant queries are caught and printed in the same way; a failed Q-RESULT reading is not repeated. A query or statement on which P1, P2, K1a-P3 or the set-up rests is not covered: its point is then not verified. No assertion treats an invariant that was `not measured` as holding. The count of `SUCCEEDED` rows for the item is read before S opens and at the end (§6).
6. `packages/db/src/embedded.ts`: let a run name the directory of the PostgreSQL binaries it uses, so that the 16 binaries are used without changing the project dependency (decision 68). The guard and `TEST_DATABASE_ADMIN_URL` are unchanged.

Editing these files is approved (decision 69); no test or R run is. No change to application code, migrations, configuration or the guard. `k0.repro.ts` and `k0dead-transition.repro.ts` are not edited; they would print `SERVER` through the helper if run.

### 9.1 K1a assertions: labelling against checking behaviour

**Principle (decisions 25, 27, 28).** Data that serves to classify the hypothesis is **collected and recorded**; it need not be an assertion that fails the test. Independent technical checks (set-up, synchronisation, data, audit, invariants) are kept. Nothing of technical value is removed merely to remove the automatic R label.

| `k1a.repro.ts` | Checks | Kind | Proposal |
|---|---|---|---|
| 50 | the shipping account was created | technical: set-up | keep |
| 74, 75 | one result row, `REQUESTING`, while A waits | technical: synchronisation (P1) | keep |
| 78 | the lease `UPDATE` changed one row | technical: synchronisation (P2) | keep |
| 109 | audit chain verifies | technical: invariant | keep |
| 110 | one simulator order for the code | technical: data invariant | keep |
| 111 | at most one `SUCCEEDED` row | technical: state invariant | keep |
| 100, `verdict` field at 101 | builds the label `R REPRODUCED …` / `INCONCLUSIVE` | labelling | remove the label |
| 112 `expect(reproduced)` | the four facts below joined | asserts the label's boolean | replace as in the next table |

| Fact now inside `reproduced` | What it is | Recorded | Asserted |
|---|---|---|---|
| B returned | that B's call **ended** is step 2 of K1a-P3 (line 80 awaits it; a call that never ends fails the test by time-out). Whether it ended **without error**, and with which outcome, is data for classification | yes: ended, ok or error, outcome, SQLSTATE; what is persisted is read by query | ending: kept as it is (the await); success: **no** |
| The row left `REQUESTING` after B | **observation only** (decision 29). It is not a condition of K1a-P3 and says nothing by itself about the business result | yes: row before and after B, from the independent connection | **no** |
| A returned | that A's call **ended** is part of P4 (line 84). Whether it ended without error is data; what it committed is read by query | yes: ended, ok or error, outcome, SQLSTATE; persisted state; and, before L3, the Q-POOL reading (§5.1.1): the ending alone is not L3 evidence | ending: kept as it is; success: **no** |
| A's status differs from B's | **the predicted failure**, judged as a difference between X (L2) and Y (L3) in the five compared fields (`status`, `waybill`, `cod_accepted`, `last_error_code`, `exception_code`), §5.1.2; that B wrote X and A wrote Y is `INFERRED` (decision 38) | yes: L1, X and Y with Q-RESULT, and what each call returned (supporting) | **no** |

- **New synchronisation check (decision 30):** A still waiting on S when B records, as in §5.1.1. It is not observed by the code today. When it cannot be confirmed the run is `INVALID RUN`; the writer records that classification, the test does not label it.
- Lines 74–75 assert the row at P1 (A's first transaction is committed). They are not the "left `REQUESTING` after B" fact and stay.

### 9.2 K4–K6: what replaces `expect(r.verdict)`

There are nine such assertions (`k4` 108, 156, 192, 228; `k5` 80, 133; `k6` 98, 148, 190; line 156 serves K4b1 and K4b2). **No automatic conclusion `REPRODUCED` remains, in particular none from a `40P01`.** Instead the following is returned by `runCycle` and printed:

| Observation to record | Source | Class of the source |
|---|---|---|
| Number of transactions that ended with `40P01` (0, 1 or 2) | the two outcomes | observed |
| PID of the transaction that received `40P01` | its PID seen waiting at P1 or P2, by name; compare with the first PID of `detail` | one pooled client per transaction (`db.ts` 59–73): VERIFIED static; the order of PIDs in `detail` is PostgreSQL behaviour, INFERRED |
| PID of the other transaction | the other wait | as above |
| For each transaction, three things kept apart: (1) what the call returned; (2) what the independent connection reads; (3) the conclusion about its commit | (1) the use case; (2) the queries of §9.3 on the admin pool; (3) the report writer | (1) observed, **not** proof of a commit; (2) observed; (3) judged from (2) |
| For each: SQLSTATE, `detail`, `where`, message | the error | observed |
| Waits (PID, name, statement, blocking PID), the output of `auditLock` (supplementary only, §5.2), audit key | P1, P2, Q-AUDITKEY | observed |

**Technical checks that stay (K4–K6).**

| Kind | `k4` | `k5` | `k6` | Helper |
|---|---|---|---|---|
| set-up and precondition | 54, 60, 68, 128, 197, 198, 206 | 46, 119 | 56, 60, 61, 76, 110, 112, 161 | database guard |
| controller lock S taken | 75 | 49, 123 | 82, 176 | — |
| synchronisation P1, P2, K46-P3 | — | — | — | `waitBlocked` (238, 240) and `settle` (244) raise when not reached |
| audit invariant | 106, 154, 190, 227 | 79, 131 | 95, 145, 188 | — |
| other invariants and data | 107, 155, 191 | 132 | 96, 97, 146, 147, 189 | — |
| **verdict (replaced)** | 108, 156, 192, 228 | 80, 133 | 98, 148, 190 | label at 255 removed |

After the change a run with no deadlock, or with two aborted transactions, can end with exit code 0. That is intended: the exit code is not an R result (§2.2), and the writer reads the recorded data.

### 9.3 K4–K6 commit verification, and query failures for K4–K6 and K1a (decisions 33, 64–66)

The independent connection is the **admin pool**: it is neither T1's, T2's nor S's. Each marker below is something that only that transaction of the scenario can have written; the queries run before S opens (the marker must be absent) and after both transactions have ended.

| ID | T1: persisted marker (query) | T2: persisted marker (query) |
|---|---|---|
| K4a | the comments of the batch exist (Q-COMMENTS) | note of B is `TEST K4a` (Q-ORDER). Not the version: the import raises it too |
| K4b1 | the comments of the batch exist (Q-COMMENTS) | an item of variant V on order C (Q-ITEMS) |
| K4b2 | the comments of T1's batch exist (Q-COMMENTS) | the comment of the other live exists (Q-COMMENTS) |
| K4c | the comments of the batch exist (Q-COMMENTS) | on order B an item of V with no source comment (Q-ITEMS) |
| K4d | the import run of the file exists (Q-RECON) | a payment of 43003 on B (Q-PAY) |
| K5a | the version is no longer in its earlier state and a new version of the batch exists (Q-VER) | note of O is `TEST K5a` (Q-ORDER) |
| K5b | a new version of batch 1 exists (Q-VER) | a decision on the version of batch 2 (Q-DEC) |
| K6b | **none: see below** | an order line for comment C; review item resolved (invariant query of §6, Q-REVIEW) |
| K6c | the import run of the file exists (Q-RECON) | a consolidation run `MANUAL` of the livestream (Q-CONS) |
| K6d | the run of file 1 exists (Q-RECON) | the run of file 2 exists (Q-RECON) |

- **Three records per transaction:** what the call returned; what the query shows; the conclusion (committed / not committed / not verified), with its ground.
- **Marker present** → committed. **Marker absent** although the transaction would have written it, and the call raised an error → not committed. **Marker absent but the call returned without error**, or the query could not be made → not verified; the disagreement is reported.
- **The two transactions are verified differently (decision 34).** The transaction that receives `40P01` is verified by its **SQLSTATE and the deadlock evidence** (§2.1). The other transaction, **which must survive, is verified as committed by its trace read from the independent connection**. The absence of the victim's marker is recorded as an observation; it is not what verifies the victim.
- The classification order is that of §2.1 (decision 46, which refines 33 and 37 as stated there). A missing commit observation gives `NO R RESULT` **only** where the predicted cycle is confirmed and that commit is needed to prove the predicted scenario (row 5c). A verified deadlock of another cycle is `NOT REPRODUCED` (row 4). Where it cannot be determined whether the cycle matches, `NO R RESULT` (row 3). An observed non-commit with the predicted cycle is `NOT REPRODUCED` (row 5b); an invalid run is `INVALID RUN` (row 1).
- That a query of another connection shows only committed data is PostgreSQL behaviour under `READ COMMITTED` (INFERRED). That nothing else wrote a marker rests on the tests running no outbox relay and no other writer (INFERRED).

**K6b, T1: the commit cannot be verified by reading state (VERIFIED static).** T1 imports D and C, both already stored with the same text: each insert does nothing and returns `duplicate` (`comment-processor.ts` 45–49), and there is no pending comment, so processing returns early (114). T1 takes row locks and **writes no row**. No query of any table can tell a committed T1 from a rolled-back one. Therefore, under decision 33, **a K6b run in which T2 receives the `40P01` — as in the `f0bbd21` series — cannot be classified `REPRODUCED`** with the evidence this draft defines; where the predicted cycle is confirmed it is `NO R RESULT` (§2.1 row 5c). A run in which T1 receives the `40P01` is not affected, because T2 writes rows. **Decided (decision 37), applied in the order of §2.1:** where T2 receives the `40P01` and no independent trace of T1's commit is enough to verify it, the run is **`NO R RESULT`**. `pg_xact_status` is not part of the evidence required of R and may not be used to raise a result; it is a separate technical research direction (§9.4). This concerns a run that would otherwise need T1's commit: the rows of §2.1 for another cycle, no deadlock and a synchronisation point not reached are unchanged.

#### Query failures: roles and classification (decisions 64–66)

A **query failure** is an error of that query, caught and recorded while the planned sequence continues (decisions 60, 64). A harness or environment failure is `INVALID RUN`. A failed query is not repeated to replace its answer. A query with two roles takes every consequence of both. The code at `f0bbd21` does not catch these errors separately (VERIFIED static; §9 lists the change).

Roles: **sync** — a synchronisation point or the set-up rests on it; **required** — the R result cannot be determined without its answer; **supporting**; **invariant**. "Continue: yes" is **INFERRED**: an error of a single statement on the admin pool does not touch the transactions of T1, T2 or S.

**Common to K4, K5 and K6**

| Query or event | Role | Continue | What is missing | Classification when it fails |
|---|---|---|---|---|
| `SERVER` | sync (the condition that the run is on PostgreSQL 16 (major version 16, any minor), decisions 65, 66) | yes | `server_version` of the target, or a target that is PostgreSQL 16 | `INVALID RUN`, also where it is read and is not PostgreSQL 16; it covers every scenario that uses that database in the run |
| Queries the scenario's actions depend on, made before S opens (ids, versions, permissions; for K5b the order of the candidates). Business-state, invariant and marker readings are not in this row | sync | no | a condition of the scenario | `INVALID RUN` (row 1) |
| The lock statement of S, on S's own connection | sync | no: an error inside S's transaction releases its lock (INFERRED) | S holding the lock | `INVALID RUN` (row 1) |
| Reading S's PID, on S's own connection | supporting and sync (it runs inside S) | no, for the same reason | S's PID and S's lock | `INVALID RUN`, because S is broken, not because the PID is missing |
| Polling for P1 and P2 | sync | no | P1 or P2 | `INVALID RUN`, with no further polling (decision 65) |
| S's `ROLLBACK` and both transactions settling (K46-P3); not a query | sync | no | K46-P3 | `INVALID RUN` (row 1). It is not commit evidence |
| SQLSTATE and `detail` of an error; not a query | required | — | the cycle, E2 | rows 2–5c as in §2.1 |
| Q-AUDITKEY in K4a, K4b1, K4b2, K4d, K5a, K5b, K6d (an advisory edge is predicted) | required for E2 | yes | the identity of the lock; E2 is **not** recorded as confirmed | row 3 `NO R RESULT` (decisions 23, 51). No deadlock stays row 2; a cycle shown by other data to be another one stays row 4 |
| Q-AUDITKEY in K4c, K6b, K6c | supporting | yes | the key numbers | not changed |
| The helper's `auditLock`, polling of `pg_locks`; `where` is not a query | supporting | yes | a supplementary observation | not changed (§2.1, §5.2) |
| Q-AUDIT, before and after | invariant | yes | I-AUDIT | `not measured` |
| Business-state queries that are not a commit marker (for example Q-DRIFT, Q-REQ, version states) | supporting | yes | the business state | not changed |

**Commit markers.** Only the marker of the transaction that must survive is **required**: where the predicted cycle is confirmed its failure gives row 5c `NO R RESULT` (decisions 33, 34, 46); under rows 2, 3 and 4 the classification does not change. The marker of the victim is **supporting** (decision 34). A failed reading before S opens, or after, leaves that marker **not verified** (decision 65 for the reading before S). Which transaction is the victim is not known in advance, so both markers are read. Every marker is read on the admin pool.

**K4**

| Scenario | Commit readings, T1 / T2 | Invariant queries | Missing when one fails |
|---|---|---|---|
| K4a | Q-COMMENTS (batch) / Q-ORDER (B) | I-STOCK; at most one line per comment | the commit of the survivor, or the invariant |
| K4b1 | Q-COMMENTS (batch) / Q-ITEMS (C) | the same two | the same |
| K4b2 | Q-COMMENTS (T1's batch) / Q-COMMENTS (the other live) | the same two | the same |
| K4c | Q-COMMENTS (batch) / Q-ITEMS (B) | the same two | the same |
| K4d | Q-RECON (file) / Q-PAY (B) | I-AUDIT only | the commit of the survivor |

**K5**

| Scenario | Commit readings, T1 / T2 | Invariant queries | Note |
|---|---|---|---|
| K5a | Q-VER / Q-ORDER (O) | I-AUDIT only | |
| K5b | Q-VER (batch 1) / Q-DEC (batch 2) | count of decisions on B2 | the count is a query separate from Q-DEC: its failure only makes the invariant `not measured` |

**K6**

| Scenario | Commit readings, T1 / T2 | Invariant queries | Particular rule |
|---|---|---|---|
| K6b | **none** / the order line for comment C **and** Q-REVIEW | I-STOCK; at most one line for C | T2's marker needs both readings (decision 65). With T2 as victim and the cycle confirmed the run is `NO R RESULT` whether or not a query fails (decision 37). With T1 as victim, a failed reading of T2's marker leaves T2 not verified: where the predicted cycle is confirmed this is `NO R RESULT` (row 5c); under rows 2–4 the classification does not change. The count of lines for C is also an invariant query: its failure makes the invariant `not measured` in every case |
| K6c | Q-RECON / Q-CONS | I-STOCK; rows of S never committed | |
| K6d | Q-RECON (file 1) / Q-RECON (file 2) | at most one row with the key of line Y | |

A failed invariant query is recorded `not measured` and does not change the R result, except for the query that has both roles in K6b.

**K1a, by the same roles:** sync are Q-ACT at P1 and K1a-P3, the reading of the `REQUESTING` row at P1, the lease `UPDATE` of P2 (its row count, decision 71), S's insert and the set-up queries the actions depend on; Q-RESULT follows decision 63 **only for the readings L1, L2 and L3**; Q-TA, the `PGOPTIONS` check and Q-POOL follow decisions 57–62; Q-AUDITBASE, Q-AUDITROW, Q-SIM and Q-SIMS are supporting; the count of `SUCCEEDED` rows, Q-AUDIT and Q-SIM where it measures the invariant of §6 are invariant.

### 9.4 Research only: `pg_xact_status` and T1 of K6b (not an R criterion, decision 37)

**Status.** A separate technical research direction. **Not proven, not part of the evidence of R, and not permitted to raise any R result.** Nothing here is to be built or tried without a new decision.

Documentation and source of PostgreSQL 16 were read. **No query was run, and nothing was installed.** Sources were fetched through a helper agent.

Sources: [functions-info 9.26.8](https://www.postgresql.org/docs/16/functions-info.html), [transaction-id 74.1](https://www.postgresql.org/docs/16/transaction-id.html), [monitoring-stats 28.2](https://www.postgresql.org/docs/16/monitoring-stats.html), [view-pg-locks](https://www.postgresql.org/docs/16/view-pg-locks.html), [explicit-locking 13.3.2](https://www.postgresql.org/docs/16/explicit-locking.html), [`xid8funcs.c`](https://raw.githubusercontent.com/postgres/postgres/REL_16_STABLE/src/backend/utils/adt/xid8funcs.c), [`README.tuplock`](https://raw.githubusercontent.com/postgres/postgres/REL_16_STABLE/src/backend/access/heap/README.tuplock), [`heapam.c`](https://raw.githubusercontent.com/postgres/postgres/REL_16_STABLE/src/backend/access/heap/heapam.c) (branch `REL_16_STABLE`).

| Question | Finding | Ground |
|---|---|---|
| Does PostgreSQL 16 have it? | Yes: `pg_xact_status(xid8) → text`, one of `in progress`, `committed`, `aborted` | documentation 9.26.8; source |
| Does T1 of K6b have a permanent transaction id before it ends? | A row lock writes the locker's transaction id into the tuple (`heap_lock_tuple` calls `GetCurrentTransactionId()`). T1's first statement locks the livestream row. So it should have one while parked at P1. That this call assigns a new permanent id was not read from `xact.c`. The documentation's own wording ("first writes to the database") does not clearly cover row locks | source; documentation; INFERRED for T1 |
| How to obtain the id before T1 ends | `pg_stat_activity.backend_xid` of T1's PID, read from the independent connection while T1 is parked at P1: T1 cannot end before S releases, so there is no race. A superuser sees all sessions. The `detail` of the deadlock also names it ("transaction N" that T2 waits for, held by T1) | documentation 28.2; K6b graph (§5.2) |
| `xid` against `xid8` | `backend_xid` is a 32-bit `xid`; the function takes `xid8`, which adds an epoch. The documentation describes the cast from `xid8` to `xid`, **not** the reverse. In a freshly created cluster the epoch should be 0, so the number would be the same; the epoch could be checked as the upper 32 bits of `pg_snapshot_xmax(pg_current_snapshot())`. **Neither is documented as a supported conversion, and neither was tried** | documentation 74.1, 9.26.8; INFERRED |
| Can it be asked from another connection after T1 ends? | The function takes an id, not a session, and reports `committed` or `aborted` for a recent transaction | documentation; source |
| Permissions | the documentation states none for this function and no permission check was found in its source; default `EXECUTE` was not verified. The admin pool is a superuser | source |
| Side effects | reading `backend_xid` and calling the function assign no transaction id according to the source; `pg_current_xact_id()` would assign one and must not be used for this | source |
| Retention and `NULL` | no time period is stated. `NULL` when the status has been discarded (older than the oldest kept commit log) or the id is invalid; a **future** id raises an error. `NULL` would mean not verified | documentation 9.26.8; source |
| Prepared transactions | reported `in progress`; K6b uses none | documentation 9.26.8 |
| Does it distinguish commit from rollback for a transaction that wrote no row? | the function reads the commit status of the id, not table data. That the status of a lock-only transaction is recorded like any other was **not** read in the source | INFERRED |

**Assessment.** Technically plausible for T1 of K6b, **not established**. The limits, which stay:

- `pg_xact_status` takes an `xid8`; `pg_stat_activity.backend_xid` is an `xid`.
- **No way of converting one into the other that preserves the epoch has been proven.** The upper-32-bit check below is an unverified idea.
- **The case of a transaction that only locked rows and wrote none is not proven**, neither how its id is assigned (`xact.c` not read) nor what the function then reports.

Decision 37 leaves **K6b with T2 as victim, the predicted cycle confirmed, at `NO R RESULT`**.

Research notes, queries **not adopted, not run, not to be run as part of R**:

```sql
-- id of T1 while it is parked at P1 ($1: T1's PID)
SELECT backend_xid::text FROM pg_stat_activity WHERE pid = $1;
-- epoch check, assigns no id
SELECT floor(pg_snapshot_xmax(pg_current_snapshot())::text::numeric / 4294967296)::bigint AS epoch;
-- after T1 has ended ($1: the id as xid8, valid only if the epoch check gives 0)
SELECT pg_xact_status($1::xid8);
```

## 10. Outside the results of this series

### 10.1 K0 — observations only

K0a, K0b-a, K0b-b and K0b-dead-transition are **supplementary observations** of how a failure is handled. They receive no R result in this series, are not evidence that a failure is repaired and are not edited.

### 10.2 K6a (CONS-1d): **NOT DESIGNED / NOT VERIFIED**

Not part of this series. No hypothesis with synchronisation points, no test, no R run. K6b, K6c and K6d do not cover it. `k6a0.probe.ts` concerns one precondition only and has no log among the current evidence.

## 11. Founder decisions

Recorded from the conversation of 2026-11-29. This table is the drafter's record; it creates no decision.

### 11.1 Confirmed

| # | Confirmed by the founder |
|---|---|
| 1 | The re-run of R on `f0bbd21`, with its logs kept, was authorised (carried out) |
| 2 | **Acceptance of R evidence** (the new results and the K-series evidence): **Not approved** |
| 3 | **Permission to cite it in ADR-016: Not approved** |
| 4 | **Permission to write C tests or to begin Phase 11: Not approved** |
| 5 | The `TEST_DATABASE_ADMIN_URL` guard is not bypassed or disabled; no production database; no user data |
| 6 | R has only `REPRODUCED` or `NOT REPRODUCED`; `INVALID RUN` and `NO R RESULT` are separate; `INCONCLUSIVE` is for C only |
| 7 | `server_version`, answered by the server, is to be added to the list of required observations of each run |
| 8 | Priority: K4–K6 and K1a. K0 and K0b-dead-transition are supplementary observations only |
| 9 | K6a is kept apart, as NOT DESIGNED / NOT VERIFIED, outside this R series |
| 10 | Creating this draft in `.local/`, and revising only this file, were permitted |
| 11 | **PostgreSQL 16 is the intended target of the new R** |
| 12 | The PostgreSQL 19.0 results are older results, used only for comparison |
| 13 | **Downloading, installing and setting up PostgreSQL 16 is not approved** |
| 14 | PostgreSQL `detail` counts as observation of E2 when it shows both waits of the predicted cycle with matching PIDs and lock types; polling is supplementary; E2 is not inferred when `detail` is insufficient; no statement is required for E2 |
| 15 | Resources match at the level PostgreSQL reports; exact row identity is not required and is never claimed from `detail` alone; no unverified `ctid` method on the unique-key waits of K6c and K6d |
| 16 | `ShareLock on transaction N`: confirmation at PID and lock-type level only, with the limit on telling cycles apart stated |
| 17 | Advisory lock: verified as the audit lock only when the audit key numbers are recorded and match; otherwise identity not verified |
| 18 | `where` (CONTEXT): collect if present; supplementary, one-sided, not required |
| 19 | Classification of K4–K6 runs as in §2.1, including another cycle and no deadlock → `NOT REPRODUCED` |
| 20 | K1a does not use the `40P01` criteria and keeps its overwrite hypothesis |
| 21 | Tests only collect evidence; the report writer classifies by hand; the exit code is not an R result |
| 22 | Recording items 14–21 in this draft was permitted. It is **not** an approval of the draft, of editing code, or of a run |
| 23 | An advisory lock not verified to be the expected audit key: E2 is not claimed as confirmed; if the evidence cannot tell the cycles apart, `NO R RESULT` |
| 24 | With a `40P01` and the other transaction not committing, confirming the cycle is distinguished from confirming the scenario; the hypothesis as a whole is not labelled `REPRODUCED` automatically |
| 25 | For K1a only the labelling assertion is proposed for removal; checks of state, audit, data and synchronisation are not removed by default |
| 26 | Valid run, predicted cycle confirmed, other transaction not committed: the cycle is recorded as reproduced; the scenario hypothesis is `NOT REPRODUCED`; state, SQLSTATE and observed cause are reported, no cause is guessed |
| 27 | K4–K6: `expect(r.verdict)` is replaced by recording the number of `40P01`, the PID that received it, the other PID, its commit or rollback, and the data needed to classify by hand |
| 28 | Observation data for classification is recorded and need not be an assertion; independent technical checks are kept (K1a and K4–K6) |
| 29 | K1a: "the row left `REQUESTING`" is not an assertion about the business result; the row before and after B is recorded as observation only |
| 30 | K1a-P3 must confirm by a reliable synchronisation that A is still waiting when B records its result: besides PID, `xact_start` and `query_start`, `wait_event_type = 'Lock'` and `pg_blocking_pids(A_pid)` still containing S's PID; if it cannot be fully verified the run is `INVALID RUN`; no `sleep` stands for the synchronisation |
| 31 | K1a: a commit is not inferred from a call returning without error; the persisted state is verified by query from an independent connection |
| 32 | K1a: K1a-P3 confirmed and the run valid, but no persisted and independently verified result of B → `NO R RESULT` (not `NOT REPRODUCED`, not `INVALID RUN`); the missing evidence and why the overwrite cannot be concluded are recorded |
| 33 | K4–K6 follow the same commit principle: the call returning without error is not enough; the return, the state read from the independent connection and the commit conclusion are recorded apart; without a verified commit of the needed transaction there is no `REPRODUCED`; no new R result is created |
| 34 | Refines 33: the transaction receiving `40P01` is verified by SQLSTATE and deadlock evidence; the surviving transaction must be verified as committed by a trace read from the independent connection; without that, no `REPRODUCED` |
| 35 | Refines 32: a result that can be read is concluded only to exist at the time of the query; B is not automatically concluded to be its writer. Existence: VERIFIED by independent query. B as creator: INFERRED without direct identification. A overwriting B: needs a chain of evidence before and after, not the final state alone |
| 36 | K1a: the lack of a worker column does not discard all evidence; a writer is not VERIFIED without direct evidence; order and data state alone are marked at the corresponding level of inference |
| 37 | K6b (point s): `pg_xact_status` is not part of the required evidence of R. If T2 receives `40P01` and no independent trace of T1's commit verifies it, the result stays `NO R RESULT`. `pg_xact_status` is only a separate, unproven research direction and may not raise an R result; its limits (`xid8` against `xid`, no proven epoch-preserving conversion, the lock-only transaction) stay stated. No helper change and no trial of the function |
| 38 | K1a (point t): the chain L1 (state before B), L2 (result X read independently while A still waits on S) and L3 (result Y read independently after A has finished) is accepted as the basis for `REPRODUCED`, if the run is valid and all required synchronisation points are reached. L1–L3 are `VERIFIED` when query and timing conditions are recorded in full; B as creator of X and A as creator of Y are `INFERRED` from execution order and the current code; the report says the attribution is an inference; no direct worker identification is required |
| 39 | K1a, supporting evidence contradicting L1–L3: if it takes away the validity of the run or refutes a required observation, no `REPRODUCED`, classified as `INVALID RUN` or `NO R RESULT` accordingly; if it lies only in supporting evidence and leaves L1–L3 valid, it is recorded and the R result is not changed automatically; no condition beyond decision 38 is added |
| 40 | K1a: `REPRODUCED` only with L1–L3 complete, the run valid and Y different from X; Y not different from X is `NOT REPRODUCED` |
| 41 | K1a: X and Y are compared only on `status`, `waybill`, `cod_accepted`, `last_error_code`, `exception_code`; one differing field is enough; `NULL` or empty against a value differs. `updated_at`, `lease_until`, `attempts` are recorded only; no other field is added |
| 42 | K1a: X is a result recorded by B only if at least one of the five fields differs from L1. If all five are unchanged, even with the row present, `NO R RESULT`, and a later difference between Y and X may not conclude `REPRODUCED`. A rule for classifying evidence, not an assertion |
| 43 | *Not a Founder Decision.* Moved to the editorial notes below on the founder's instruction; the number is kept and is not reused |
| 44 | K1a: the audit result event and B's returned value are supporting evidence, not required to confirm L1–L3; a contradiction in them does not by itself refute L1–L3 but weakens or prevents a firm conclusion about the actor; what is `VERIFIED` by independent query is kept apart from what is `INFERRED` |
| 45 | K1a classification order: invalid run → `INVALID RUN`; a required L1–L3 observation missing → `NO R RESULT`; L2 not showing that B recorded a result → `NO R RESULT`; otherwise Y differs from X on the five fields → `REPRODUCED`, else `NOT REPRODUCED`; contradicting supporting evidence does not itself change that result and the limit on actor inference is stated; no new result label |
| 46 | K4–K6: `NO R RESULT` for missing commit evidence only where that commit is needed to prove the predicted deadlock scenario; a verified deadlock of another cycle is `NOT REPRODUCED`; where it cannot be determined whether the cycle matches, `NO R RESULT` |
| 47 | Field comparison for X against L1 and Y against X: `NULL`/`NULL` same; `NULL`/empty string different; `NULL`/value different; empty/empty same; equal values same; different values different. No unhandled SQL comparison that yields unknown for `NULL`; `NULL` is not normalised to an empty string; the five fields are unchanged |
| 48 | The five business fields are the data required for comparison. `updated_at`, `lease_until`, `attempts` are supplementary metadata: their absence does not by itself invalidate L1, L2 or L3; a missing one is named and not guessed. A missing compared field needed for the comparison gives `NO R RESULT`. Metadata enters neither the condition for X being B's result nor the X/Y difference |
| 49 | Decision 46 **Refines** decisions 33 and 37 in the scope of the commit-evidence condition of K4–K6. Rows 33 and 37 are not rewritten; what is not refined stays in force; the missing-commit condition does not apply to every deadlock case |
| 50 | K1a: evidence of the commit of A's carrier transaction and of the rollback of S is supplementary; lacking these two alone does not give `NO R RESULT` when the required L1–L3 observations are complete and valid; neither is claimed without evidence; if missing evidence means A cannot be verified to have finished for L3, L3 is not achieved and the result is `NO R RESULT` |
| 51 | `NO R RESULT` for an unverified advisory lock, as missing comparison data, only where the advisory lock is a required resource and edge of the predicted cycle; not applied to cycles with no advisory lock predicted; other deadlock conditions and decisions stay |
| 52 | K1a: a contradiction in simulator call counts or simulator orders does not by itself refute L1–L3; it affects classification only if it directly refutes a required observation, a validity condition or the laid-down independent evidence; if it only weakens the inference about the writer, the limit is recorded and the result is not changed |
| 53 | Q-POOL evidence for K1a L3: (1) option (i): an independent query of `pg_stat_activity` from the admin pool, identifying A's pool by its own `application_name`; (2) the backend recorded at P1 must appear in the result; (3) at least one backend of A's pool must be returned; (4) every backend returned has `state = 'idle'` and `xact_start IS NULL`; (5) Q-POOL is run once, with no retry to find a passing result; (6) if any condition is not met, A is not verified to have finished, and where P4 was reached the result is `NO R RESULT`; (7) `track_activities` must be verified on at the PostgreSQL 16 target; `current_setting('track_activities')` on the admin connection is not by itself evidence for the backends of A's pool; (8) a static check of configuration and code confirms that pool A does not override it; if that cannot be verified, Q-POOL is not enough to prove L3; (9) Q-POOL proves only that no transaction of A's pool was open at the moment of reading, not commit or rollback; (10) that only A used the pool in the interval and that A opens no new transaction after its call ends stay INFERRED; (11) Y differing from X is not a condition for verifying that A has finished. P4 (S's `ROLLBACK` returned and A's call ended) is a synchronisation point, not commit evidence; P4 not reached is `INVALID RUN`; P4 reached with Q-POOL failed or not validly performed or read, or Y unreadable, is `NO R RESULT` |
| 54 | Verification of `track_activities` for decision 53, in two parts, both required: (a) on the PostgreSQL 16 target, before the run, the sources of the setting are checked: it is on with no pending restart, no configuration-file or role/database entry sets it off, `lsc_app` cannot set it, and `PGOPTIONS` is not set; (b) every backend returned by Q-POOL has `state = 'idle'`. (a) alone, including the admin connection's value, is not evidence for any backend of A's pool; that `idle` implies an enabled setting rests on the PostgreSQL 16 source and is stated as INFERRED; if either part fails or cannot be read, the condition is not met |
| 55 | Refines 54, part (a): no configuration-file entry for `track_activities` sets it off or carries an error; no role or database setting applying to `lsc_app` or the target database sets `track_activities` to any value, including `on`; `lsc_app` cannot set it and is not a superuser. The other conditions of decision 54 are unchanged |
| 56 | Refines 54, part (a): the checks are made on the PostgreSQL 16 target in the run itself, after set-up and before S opens. The criteria of 54 and 55 are unchanged |
| 57 | Refines 53 and 54 as to the classification where Q-TA or Q-POOL gives no pass, in the priority of `TEST_STRATEGY.md` §6.3 and decision 45. `INVALID RUN`: a Q-TA check left out because a required procedure was not followed; Q-POOL not made in the required sequence; any other independent breach of procedure that takes away the validity of the run. `NO R RESULT`, in a run otherwise valid: a Q-TA check or Q-POOL was made but the query failed, could not be read or gave no valid result; Q-TA was read validly and a condition of part (a) does not hold; Q-POOL was read validly and a criterion is not met, including the backend seen at P1 being absent. A query failure that is itself a harness or environment failure under §6.3 is `INVALID RUN`. Q-POOL is not retried into a pass |
| 58 | Refines 50: where decision 57 gives `INVALID RUN`, that classification applies first, as step 1 of decision 45. The `NO R RESULT` of decision 50 for an unverified end of A applies only in a run that is otherwise valid. The rest of decision 50 is unchanged |
| 59 | Refines 57: for classification, the `PGOPTIONS` check is treated as a Q-TA check |
| 60 | Refines 57: a query failure of a Q-TA check or of Q-POOL is an error of that query that is caught and recorded while the planned sequence continues to its end: `NO R RESULT` in a run otherwise valid. A harness or environment failure is one that stops or breaks the planned sequence, including loss of the server or of the admin connection, or a fault of the test code outside the query itself: `INVALID RUN` |
| 61 | Refines 57: Q-POOL made more than once, for any reason, is Q-POOL not made in the required sequence: `INVALID RUN`. Every reading made is printed |
| 62 | Confirms 57: where part (a) is validly checked and a condition is not met, the classification is NO R RESULT in a run otherwise valid. This failure of a target configuration condition does not, by itself, make the run an invalid harness or environment run under §6.3. Any independent procedural, harness or environment failure remains subject to step 1 of decision 45. |
| 63 | Extends the principle of decision 60 to the K1a readings L1, L2 and L3: a query failure of Q-RESULT at any of them is caught and recorded while the planned sequence continues to its end: `NO R RESULT` in a run otherwise valid. A harness or environment failure as defined by decision 60 is `INVALID RUN`. A failed reading is not repeated to replace it |
| 64 | Query failures in K1a and K4–K6 not governed by decisions 57–63. A query failure is as in decision 60: an error of that query, caught and recorded while the planned sequence continues; a harness or environment failure remains `INVALID RUN`. Each query takes its rule from its role in that run: (1) a query or event on which a synchronisation point or the set-up of the scenario rests follows that point: not verified is `INVALID RUN`, and it is never treated as supporting; (2) required result evidence, without whose answer the R result cannot be determined: `NO R RESULT` in a run otherwise valid, in the order of decision 45 (K1a) or of the §2.1 table (K4–K6); (3) supporting evidence: recorded as missing, and the classification does not change because of it; (4) an invariant query: `not measured`, never "holds"; the R result does not change unless the same query is also required result evidence. A query with two roles takes every consequence of both. A failed query is not repeated to replace its answer |
| 65 | Applies 64: (a) `SERVER`: where `server_version` of the target cannot be verified, the verification condition that the run is on PostgreSQL 16 is not established: `INVALID RUN`; (b) K6b: the commit marker of T2 needs both its readings, the order line for comment C and Q-REVIEW; if either fails, the commit of T2 is not verified; (c) a failed polling query on which P1 or P2 rests makes the point not verified: `INVALID RUN`, with no further polling; (d) a failed reading of a commit marker before S opens leaves that marker not verified |
| 66 | Extends 65(a): where `server_version` of the target is read and is not PostgreSQL 16, the verification condition that the run is on PostgreSQL 16 is not established: `INVALID RUN` |
| 67 | Approval is in two stages: (1) the criteria, and editing the code, with no run; (2) after §1 is filled (commit, hashes, environment), approval to run |
| 68 | PostgreSQL 16 for the new R: separate binaries `@embedded-postgres/windows-x64` 16.16.0-beta.19, outside the project `node_modules`; `packages/db/src/embedded.ts` gets a way to name them; the project dependency, the development database, `npm test` and the guard are unchanged |
| 69 | Stage 1 approved on the draft of SHA-256 `58ff698c…40fc`: record the decisions, edit the five files of §9 and `packages/db/src/embedded.ts`, run lint and typecheck, commit locally on the current branch. No push, no test, no R. `package.json` and `apps/web/next-env.d.ts` are left out |
| 70 | Refines 13, download only: `windows-x64-16.16.0-beta.19.tgz` from registry.npmjs.org may be downloaded into a separate directory and unpacked, with its integrity recorded; no script is run; if the Windows package needs one, stop and ask |
| 71 | K1a P2 is verified by the lease `UPDATE` changing exactly one row. A later read of the lease is supporting; L1 stays under decision 63 |
| 72 | One shake-down run declared in advance not to be evidence, then one main run per scenario; the K1a lease `UPDATE` of one row on the temporary database is approved. This is not an approval to run |
| 73 | The two rules of §2 that are not in `TEST_STRATEGY.md` §6 are agreed |
| 74 | The supplementary lock observations of §5.2 are not added to the helper |

**Editorial notes (instructions on the text; not Founder Decisions).**

- **Former row 43** was recorded as: "K1a: L1 (before B processes), L2 (independent admin read while A still waits on S) and L3 (independent admin read after A has finished) each read the five compared fields and, for record, `updated_at`, `lease_until`, `attempts`, filtered by `tenant_id` and `export_item_id`, with the moment and connection stated" It was an instruction about what the draft must describe, which the drafter had listed as a decision. The founder directed that it be moved here. It still instructs the text: §4 (Q-RESULT) and §5.1.2. Where it says that each reading also takes `updated_at`, `lease_until` and `attempts` "for record", decision 48 says what their absence means. The number 43 is not reused and no other row is renumbered.
- Wording of evidence classes: `VERIFIED (static)` for reading code or schema; `VERIFIED (run)` only for a result actually obtained in a suitable run; `NOT RUN` or `MISSING` otherwise. In rows 35, 36, 38 and 44 above, the word "VERIFIED" names the level an independent query **can** give in a run; **none has been obtained** under those rows. The rows are not rewritten.
- The statement on tenant filters in §4 is limited to queries that read tenant-scoped data; it does not weaken the filter of Q-RESULT and L1–L3.

**History note on decision 30 (not a decision).** Row 30 was first recorded as: "K1a P3 must confirm by a reliable synchronisation that A is still waiting when B records its result; if it cannot be confirmed the run is `INVALID RUN`; no `sleep` stands for the synchronisation" In a later editing round — the one that recorded decisions 32 and 33 — the founder instructed that K1a-P3 must also require `wait_event_type = 'Lock'` and that `pg_blocking_pids(A_pid)` still contain S's PID. The drafter wrote that addition into row 30 in place, and renamed "K1a P3" to "K1a-P3", instead of giving it a new number. Those two conditions are therefore a **later addition on the founder's instruction**, not part of decision 30 as first recorded. The row and the numbering are left as they are.

### 11.2 Open (PENDING FOUNDER DECISION)

| # | Open point |
|---|---|
| a | Approval of this draft: stage 1 given (decisions 67, 69). Stage 2, with §1 filled, is open |
| b | Closed by decision 69 |
| c | Closed: the labelling is to change as in §2.2 when the code is edited (decisions 19–21). The edit itself is open (b) |
| d | Closed by decision 72 |
| e | Local commit: closed by decision 69. Push is open |
| f | Method decided (decision 68) and the download approved (decision 70). Running any script of the package, and setting the environment up beyond that, are open |
| g | Closed by decision 72 |
| h | The desired business outcomes: the proposals of §7 and the questions of §7.1 (K4a, K4c, K4d, K6b, K1a) |
| i | Closed by decision 73 |
| j | Closed by decision 72 |
| k | Approval to run |
| l | K6a: when and whether to design it |
| m | Closed by decision 74 |
| n | Closed by decision 23 |
| o | Closed by decision 26 |
| p | Closed by decisions 27 and 28 (§9.2) |
| q | Closed by decision 32 (§5.1.1) |
| r | Closed by decision 33 (§9.3) |
| s | Closed by decision 37 (§9.3, §9.4) |
| t | Closed by decision 38 (§5.1.2) |
