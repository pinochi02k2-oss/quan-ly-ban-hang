# Corrections to REPORT.md — main R run, PostgreSQL 16.16, commit `58a4d8a`

**Status: DRAFT, internal, not approved.** Written 2026-11-29 by the coding agent, who also wrote the tested code and `REPORT.md`. It is not an independent review.

- It adds to `REPORT.md` (SHA-256 `f0d022073a1a4fd104364110e38acf1aab806ce9b15c21ee0fa98622d4ea5e32`). `REPORT.md`, `PRE-RUN.md`, `APPROVAL.md` and the logs are not edited.
- It changes **one R result, K1a**, following the founder's decision recorded in C8. It changes no other result, accepts no evidence, closes no open point of PRE-RUN section 11.2 and changes no criterion of the PRE-RUN.
- No scenario, test or database query was run to write it. Sources: the main-run logs, the PRE-RUN, `APPROVAL.md`, the shake-down declarations, the code at `58a4d8a` and the session transcript (times of the founder's replies).

## C0. Approval of the main run (fact record)

| Item | Record |
|---|---|
| Question put to the founder | "Bạn phê duyệt PRE-RUN và cho chạy lượt chính (run.sh --run) không?" |
| Reply | "Duyệt và chạy", 2026-11-29 21:09:34 +07 (session transcript; no signature or other authentication) |
| Scope stated with the question | PRE-RUN SHA-256 `e10c71cc…8a90` with the two differences from the words of section 9 (open point a); one main run per scenario with `run.sh` SHA-256 `a1ff6d96…9775` (open point k) |
| Excluded | acceptance of evidence, citation in ADR-016, C tests, Phase 11, push; `APPROVAL.md` also excludes a repeated run |
| Recorded | `APPROVAL.md`, 21:09:42 (written by the agent). `REPORT.md` does not cite it |
| Run | the first log starts 21:09:53, the last ends 21:10:44 |

- The approved `PRE-RUN.md` still reads "NOT approved" and "Main run: none", and lists points a and k as open. It was last edited before the approval and was not updated afterwards.
- **PENDING FOUNDER DECISION:** whether and where a and k are recorded as closed.
- **PENDING FOUNDER DECISION:** point f ("setting the environment up beyond that"). The run initialised clusters from the 16.16 binaries; the approval did not name f.
- This approval does not touch points e (push), h or l.

## C1. K6b: how it will be remedied (adds to `REPORT.md` section 3)

The PRE-RUN (section 2) and `TEST_STRATEGY.md` section 6 require for `NO R RESULT`: the missing observation, the cause, and how it will be remedied.

| Item | Record |
|---|---|
| Missing observation | verification by query that T1 committed |
| Cause | T1 only takes row locks and writes no row |
| How it will be remedied | **No remedy is adopted. PENDING FOUNDER DECISION.** PRE-RUN section 9.4 (`pg_xact_status`) is research only, not established, and not to be run as part of R |

## C2. Shake-down runs (adds to `REPORT.md` sections 1 and 6; not evidence)

| | First | Second |
|---|---|---|
| Founder's reply | "Cho chạy thử", 21:02:57 | "Cho thử thêm", 21:07:21 |
| Commit | `de619f0` | `58a4d8a` |
| Declared before the run | `phase-11-r-shakedown-de619f0/DECLARATION.md` | `phase-11-r-shakedown2-58a4d8a/DECLARATION.md` |
| Technical record | exit 0, 11 tests passed, server 16.16 | exit 0, 11 tests passed, server 16.16 |
| Classification | none | none |

- Decision 72 provides for **one** shake-down run. The second was approved in the conversation only; no row of PRE-RUN section 11.1 records it, and section 1 of the approved PRE-RUN mentions only the first. The founder was told of the second run before approving the main run.
- Decision 73 requires every run to be reported. This section reports both.
- **PENDING FOUNDER DECISION:** whether a later decision row records the second run.

## C3. Form of the business state (deviation from section 3, O3)

O3 asks for the business state "printed on its own line". It was printed **inside** the one JSON line of each scenario: under `before` and `after` (K4–K6), and under `B0`, `B1`, `end` and related keys (K1a).

## C4. PIDs, `detail` and log positions (adds to `REPORT.md` section 3)

P1: `first` seen blocked by S. E1: `second` seen blocked by `first`; in all ten scenarios it is also the victim of `40P01`. The `SERVER` line is line 54 of each of the four logs.

| Scenario | Log position | S | P1 | E1, victim |
|---|---|---|---|---|
| K4a | `logs/k4.log:60` | 20700 | T2 2024 | T1 4968 |
| K4b1 | `logs/k4.log:64` | 1556 | T2 2024 | T1 4968 |
| K4b2 | `logs/k4.log:68` | 28644 | T2 2024 | T1 4968 |
| K4c | `logs/k4.log:72` | 3164 | T1 4968 | T2 2024 |
| K4d | `logs/k4.log:76` | 15568 | T2 2024 | T1 4968 |
| K5a | `logs/k5.log:60` | 28516 | T2 10688 | T1 25956 |
| K5b | `logs/k5.log:64` | 9340 | T2 10688 | T1 25956 |
| K6b | `logs/k6.log:60` | 14304 | T1 27048 | T2 13480 |
| K6c | `logs/k6.log:64` | 7180 | T1 27048 | T2 13480 |
| K6d | `logs/k6.log:68` | 22984 | T2 13480 | T1 27048 |

`detail` as logged (`//` stands for the line break):

```text
K4a   Process 4968 waits for ShareLock on transaction 852; blocked by process 2024. // Process 2024 waits for ExclusiveLock on advisory lock [16384,904459727,88742310,1]; blocked by process 4968.
K4b1  Process 4968 waits for ShareLock on transaction 869; blocked by process 2024. // Process 2024 waits for ExclusiveLock on advisory lock [16384,904459727,88742310,1]; blocked by process 4968.
K4b2  Process 4968 waits for ShareLock on transaction 888; blocked by process 2024. // Process 2024 waits for ExclusiveLock on advisory lock [16384,904459727,88742310,1]; blocked by process 4968.
K4c   Process 2024 waits for ShareLock on transaction 900; blocked by process 4968. // Process 4968 waits for ShareLock on transaction 901; blocked by process 2024.
K4d   Process 4968 waits for ShareLock on transaction 916; blocked by process 2024. // Process 2024 waits for ExclusiveLock on advisory lock [16384,904459727,88742310,1]; blocked by process 4968.
K5a   Process 25956 waits for ShareLock on transaction 870; blocked by process 10688. // Process 10688 waits for ExclusiveLock on advisory lock [16384,3864403959,3499482647,1]; blocked by process 25956.
K5b   Process 25956 waits for ShareLock on transaction 970; blocked by process 10688. // Process 10688 waits for ExclusiveLock on advisory lock [16384,2689913075,1485670900,1]; blocked by process 25956.
K6b   Process 13480 waits for ShareLock on transaction 855; blocked by process 27048. // Process 27048 waits for ShareLock on transaction 856; blocked by process 13480.
K6c   Process 13480 waits for ShareLock on transaction 940; blocked by process 27048. // Process 27048 waits for ShareLock on transaction 941; blocked by process 13480.
K6d   Process 27048 waits for ShareLock on transaction 1030; blocked by process 13480. // Process 13480 waits for ExclusiveLock on advisory lock [16384,896506914,550144982,1]; blocked by process 27048.
```

K1a: `logs/k1a.log:60`; S 21692, A 8416.

## C5. Limits of statement identification (qualifies `REPORT.md` section 3)

Statement texts are cut at 200 characters. In these `SELECT` statements the locking clause cannot be seen:

| Scenario | Wait | Characters logged | Table in the logged text | Other support |
|---|---|---|---|---|
| K4a | E1 | 200 | **not visible** | `where`: while locking tuple (0,5) in relation "orders" |
| K5b | P1 | 200 | `order_approval_requests` | none: the error has no `where` for P1 |
| K6b | P1 | 200 | **not visible** | none: the error has no `where` for P1 |
| K6b | E1 | 200 | **not visible** | `where`: while locking tuple (0,3) in relation "livestreams" |
| K6c | E1 | 200 | **not visible** | `where`: while locking tuple (0,8) in relation "orders" |

- Where the table is not visible, the statement is identified by its column list, plus `where` for E1. Matching a column list to a statement relies on reading the code.
- Where a cut `INSERT` or `UPDATE` is shown, verb and table are visible. Which side issued it rests on `application_name`.

## C6. Invariants that hold trivially (adds to `REPORT.md` section 5)

- **K6b:** T2 was rolled back and T1 writes no row. Stock (sellable 19, reserved 1), items, comments, review item, lines of C (0) and the audit chain (19 events, same head hash) are identical before and after. `I-STOCK`, "at most one line for C" and `I-AUDIT` therefore hold trivially; they say nothing about correctness under concurrent writes.
- **K6c, an added observation:** "rows of S never committed" holds by construction, because the test always rolls S back.
- The trivial cases `REPORT.md` already states (K4a, K4b1, K4b2) stand.

## C7. Limits kept unchanged

- K4c, K6b, K6c: the cycle matches at **PID and lock-type level only**; it cannot be told apart from another cycle of the same lock type between the same two transactions.
- K1a: that B wrote X and A wrote Y stays **`INFERRED`**. K1a now has no R result (C8).

## C8. K1a: what the log records, against PRE-RUN section 5.1.2

Section 5.1.2: a link is complete when it records all five compared fields, **with the query used** (tenant and export item filter, admin connection) **and its moment**; a link whose query or timing condition is not recorded in full does not qualify.

| Matter | Read directly from the log | Taken from code or inferred | Not in the log |
|---|---|---|---|
| Five fields of L1, L2, L3 | all present | | |
| Moment of L1, L2, L3 | `at`: 2026-11-29T14:10:01.031Z, 2026-11-29T14:10:01.197Z, 2026-11-29T14:10:01.206Z (client clock, taken just before the query is sent) | | |
| Q-RESULT | | from the code at `58a4d8a` (the log header records commit and object hashes) | the SQL text |
| Tenant and export item filter | `ids` holds both values; the rows of L1–L3 carry the same result `id` | that these were the parameters: from the code | the parameters of each reading |
| Admin connection | | from the code | name, PID or kind of the reading connection |
| L1 before B started | L1 shows `REQUESTING` | order of the code; `updated_at` | time B started |
| L2 after B ended | `B.ms`; the row has changed | the code awaits B before reading | time B ended |
| L2 while A still waited | K1a-P3: five conditions met, read after L2 | that S was not rolled back at L2: from the code | time of K1a-P3; time of S's rollback |
| L3 after P4 and Q-POOL | Q-POOL: backend `idle` | order of the code | times of S's rollback, of A's end and of Q-POOL |

`updated_at`, `state_change`, `A.ms` and `B.ms` are in the log but are not time marks of the procedure.

### Founder decision and its effect

**Decision (founder, 2026-11-29, in the conversation).** Asked whether a query that is only inferred from the tested commit meets "query used", the founder answered **"Không đạt"** (it does not). The decision is recorded here only; PRE-RUN section 11.1 has no row for it.

**Effect.** L1, L2 and L3 are not recorded in full, so none of them qualifies as a link (section 5.1.2). The run is otherwise valid, so step 2, item (i), of decision 45 applies:

| Scenario | Was, in `REPORT.md` | Now |
|---|---|---|
| K1a | `REPRODUCED`, attribution `INFERRED` (step 4a) | **`NO R RESULT`** (step 2) |

- This replaces the K1a line of `REPORT.md` section 2 and the conclusion of its section 4. Steps 3, 4a and 4b are not reached.
- `REPORT.md` section 4 labels the three readings and the change from X to Y **`VERIFIED (run)`**. That label is **withdrawn**: section 5.1.2 gives it to a link only when fields, query and moment are recorded. The values stay in the log as observations and support no R result.
- It is not `NOT REPRODUCED` and not `INVALID RUN`: the hypothesis is neither confirmed nor refuted. The run is not counted among the runs that reached a conclusion.
- The K1a invariants of `REPORT.md` section 5 stay as recorded; this decision concerns the links, not the invariant queries.

**Record required for `NO R RESULT`.**

| Item | Record |
|---|---|
| Missing observation | L1, L2 and L3 recorded with the query used (tenant and export item filter, admin connection) |
| Cause | the test prints a label, a time and the rows of each reading, not the SQL, its parameters or the connection |
| How it will be remedied | **PENDING FOUNDER DECISION.** A possible remedy, not adopted: the test prints the query, parameters and connection of each reading and the times of the ordering steps of C8, then K1a alone is run again. Editing the test and running it each need the founder's permission |

- The decision answers the query only. Whether the "timing condition" of each link is met by what the log records (the table above) was **not** decided.
- Results of the main run after this decision: nine `REPRODUCED` (K4a, K4b1, K4b2, K4c, K4d, K5a, K5b, K6c, K6d) and two `NO R RESULT` (K6b, K1a). None is accepted.
