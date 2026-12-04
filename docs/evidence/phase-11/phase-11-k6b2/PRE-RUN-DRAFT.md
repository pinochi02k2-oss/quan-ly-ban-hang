# PRE-RUN (DRAFT) — K6b-2, a variant of K6b (CONS-1e)

**Status: DRAFT. Nothing here authorises an edit of a test, a run, a commit or a push.** Written 2026-11-29 by the coding agent on the Founder's instruction. Local, git-ignored. It changes no approval or acceptance status.

Marks used: **[CONFIRMED]** a Founder decision; **[PROPOSED]** the drafter's proposal, pending the Founder; **[CODE]** read from code or schema at `e0b168c`; **[INFERRED]** from order of execution or PostgreSQL behaviour; **[NOT RUN]** only a run can show it.

## 0. Why, and relation to K6b

K6b of the main run is `NO R RESULT`: with T2 as victim, T1 only takes row locks and writes no row, so no query can show that it committed (decision 37). K6b-2 adds one new comment **E** at the end of T1's batch, so that T1 leaves a row.

- K6b-2 is **a variant, not K6b**. K6b and its record (`../phase-11-r-main-58a4d8a/`) stay as they are, `NO R RESULT`. No result of K6b-2 changes or replaces it. **[PROPOSED]** (name and standing)
- Decision 37 is **not** amended. `pg_xact_status` is not used.

## 1. Base

`../phase-11-r-main-58a4d8a/PRE-RUN.md`, SHA-256 `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90`. `docs/TEST_STRATEGY.md` §6 stays the single source above both.

**[PROPOSED]** The following parts of the base apply to K6b-2 as they apply to K6b, except where sections 2 to 8 below say otherwise: section 0; section 2 including 2.1; section 3; section 4 (the queries K6b uses); section 5 (introduction and the K6b row); section 5.2 (K6b); section 6 (K6b); section 7 (K6b); sections 9.2 and 9.3 (K6b); decisions 1–74 as far as they concern K4–K6. K1a parts and section 9.4 do not apply. Statements of the base about code at `f0bbd21` describe their own time.

## 2. Founder decisions for K6b-2

| # | Decision | Founder's words |
|---|---|---|
| K6B2-D1 | If E does not come out `NO_INTENT`, or T1 fails at the step that processes E, the run is `INVALID RUN` | "Tính INVALID RUN" |
| K6B2-D2 | **Every error of T1 other than `40P01`** makes the run `INVALID RUN`, at whatever step it arises. It widens the second half of D1, because the outcome records no step | "Mọi lỗi T1" |
| K6B2-D3 | If Q-COMMENTS **after** the run fails and there is no deadlock, or the cycle is a different one from the predicted cycle, the classification is `NO R RESULT` | "NO R RESULT", answering "Khi Q-COMMENTS sau chạy lỗi mà không có deadlock hoặc là chu trình khác, tính NO R RESULT chứ?" |
| K6B2-D4 | The identity of the connection of a Q-COMMENTS reading is taken with **Q-CONN**, as in the K1a run; a failure of Q-CONN is treated as a failure of the required marker query (section 5.1) | "Dùng Q-CONN", answering "Danh tính kết nối lấy bằng Q-CONN như K1a, lỗi thì tính như marker bắt buộc lỗi, chứ?" |
| K6B2-D5 | The same where Q-COMMENTS **before** S opens fails and there is no deadlock, or the cycle is a different one: `NO R RESULT` | "Cũng NO R RESULT", answering "Q-COMMENTS lần đọc trước lỗi mà không có deadlock hoặc chu trình khác, cũng NO R RESULT chứ?" |
| K6B2-D6 | Confirms the reading of D1, in four parts: (1) E exists with a `parse_status` other than `NO_INTENT`: `INVALID RUN`; (2) T1 has an error other than `40P01`: `INVALID RUN` under D2; (3) E does not exist although T1 returned without error: `NO R RESULT`, **in every case**, also with no deadlock or a different cycle; (4) T1 receives `40P01`: the cycle and the survivor's marker are judged as in section 6 | "Tôi xác nhận cách hiểu D1 như đề xuất" with the four parts; then "Trong mọi trường hợp", answering "E vắng dù T1 trả ok có là NO R RESULT cả khi không có deadlock hoặc chu trình khác không?" |

All six apply to K6b-2 only. D1 and D2 do not change row 5b of base 2.1 for K6b or any other scenario. D6 (3) departs, for K6b-2 only, from base rows 2 and 4: an absent E leaves D1 unchecked. D3 and D5 depart, for K6b-2 only, from the base rule that a failed marker reading leaves the classification under rows 2 and 4 unchanged: without the reading after the run, whether E is `NO_INTENT` (D1) cannot be checked; without the reading before, that E was absent is not established. The errors are still printed and reported in full. The decisions were given in the conversation; this draft is their first written record.

D1 and D2 do not cover a `40P01` of T1, nor an error of T2.

## 3. Set-up and input

As base section 5, K6b row, with one change.

| Item | Value |
|---|---|
| Tenant | its own |
| Livestream | code `K61`, stock 20, started (`LIVE`) |
| Imported before the run | D (`K61`), then C (`K61 x50`); C is `NEEDS_REVIEW` with an open review item |
| **E**, not imported before | text: the constant `TEST xin chào`; `platformCommentId` `TEST-E-<random UUID>`; author of its own; platform time after C's **[PROPOSED]** |
| S | holds comment D `FOR UPDATE` |
| T1 | `ImportComments` **[D, C, E]**, E last **[PROPOSED]** |
| T2 | `ResolveReviewItem` C (`CREATE_ITEM`, quantity 1) |

- The text of E **must contain no digit**. With none, `parseComment` finds no code-like token and returns `NO_INTENT` (`comment-parser.ts` 91–93, 106–110). **[CODE]** The text is a constant: nothing random is put in it. The id may hold a UUID; it is not parsed.
- E must be **last**: the statements of T1 up to the wait for C are then the same as in K6b. **[CODE]**

## 4. What T1 does after the cycle, and the cycle itself

1. Up to the wait for C, T1 runs the same statements as in K6b; T2 and S are unchanged. The wait-for graph of the predicted cycle is therefore that of base 5.2 for K6b. **[INFERRED]** from **[CODE]**
2. E is inserted only after T1 has the lock on C, that is after T2 has aborted. **[INFERRED]**
3. For E, T1 then: inserts E (a `KEY SHARE` foreign-key check on the livestream T1 already holds); locks the livestream again and the pending comments (E only); reads the lineup, the product and its variants without a locking clause; updates E to `NO_INTENT`; commits. No order, stock, customer, audit, outbox or AI write; no advisory lock. **[CODE]**
4. That no statement for E waits on anything **[INFERRED]**; **[NOT RUN]**.
5. If T1 is the victim, E is never inserted. **[CODE]**

**Predicted failure:** unchanged. Exactly one transaction ends with `40P01`, the other commits, and the evidence matches the K6b cycle at **PID and lock-type level only** (base 2.1: both edges are `ShareLock on transaction`).

**Synchronisation points:** unchanged: P1 (T1 waits on S), P2 (T2 waits on T1), K46-P3 (S rolls back, both settle).

## 5. Readings

| Reading | When | Role **[PROPOSED]** |
|---|---|---|
| Q-COMMENTS for **D, C and E** (`platform_comment_id`, `parse_status`, `order_item_id`) | before S opens; after both ended | T1's commit marker (row E) and the validity condition of D1 |
| The base's T2 marker: order lines of C, and Q-REVIEW | before; after | as in base 9.3 and decision 65(b) |
| **Q-XMIN** (new): `SELECT xmin::text AS xmin FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = $2` for E | after both ended | **supporting** |
| Invariant and business-state readings of K6b | as base | as base |

**T1's commit marker is the row E:** absent before S opens, present after both ended. By the base's rule it is **required** when T1 must survive (T2 is the victim) and supporting when T1 is the victim; this is not a new role.

- Row E is written by T1's transaction only: one client, no savepoint, no second connection on the path. **[CODE]** Another connection sees it only after that transaction commits, and never if it rolls back. **[INFERRED]** (PostgreSQL)
- **Q-XMIN**: E's `xmin` is expected to equal the transaction number `N` in the `detail` line "Process <T2> waits for ShareLock on transaction N; blocked by process <T1>". **[INFERRED]**, **[NOT RUN]**. A different value is reported and left to the Founder (decision 73); it is not decided by the drafter or by the test.
- **[PROPOSED]** Each reading that serves as a marker records its SQL, parameters, connection and times, and the test prints a list of marks ordered by `seq`, as in the K1a run, so that the question raised for K1a ("query used") does not recur.

### 5.1 The two Q-COMMENTS readings

Specified by the Founder's instruction for this revision of the draft. The draft as a whole is still not approved.

**SQL**, the same string for both readings, sent and recorded as sent:

```sql
SELECT platform_comment_id, parse_status, order_item_id FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = ANY($2) ORDER BY 1
```

**Parameters:** `$1` the tenant of the scenario; `$2` the platform comment ids of D, C and E.

**Q-CONN (K6B2-D4 [CONFIRMED])** gives the identity of the connection, for the **before** and the **after** reading alike:

```sql
SELECT pg_backend_pid() AS pid, current_user AS "user", current_database() AS database, current_setting('application_name') AS application_name
```

- It runs on the **same client** as the Q-COMMENTS reading, immediately before it.
- It is not retried.
- If it fails, this is treated as a failure of Q-COMMENTS **of that reading**: the same role and the same classification, by the survivor and the cycle (sections 5.1 and 6; for the **after** reading with no deadlock or a different cycle, K6B2-D3). The `INVALID RUN` grounds keep precedence.
- **[PROPOSED]**, not part of D4: a failure to check the client out of the admin pool is a harness failure, `INVALID RUN`, as in the K1a run.

| Reading | When | Connection | What it must show |
|---|---|---|---|
| **before** | before S opens | admin connection: none of T1's, T2's or S's | **E is absent.** If E is present, row 1b of section 6 |
| **after** | after **both** T1 and T2 have ended | admin connection, queried independently of T1, T2 and S | whether row E exists, and its `parse_status` |

**Each reading records**, each on its own, never taken from the code afterwards:

| Field | Content |
|---|---|
| `sql` | the string that was sent |
| `params` | the values that were bound |
| `connection` | the identity of the connection used: that it is the admin pool, its backend PID, user, database and `application_name`. No connection string or password |
| `sentAt` | when the test process sent the query |
| `returnedAt` | when the result, or the error, came back |
| `rows` | the rows as returned |

- **No retry.** Each reading is made once. A reading that failed or surprised is not repeated to replace it.
- **A failed required marker query results in `NO R RESULT`** in a run otherwise valid. The error is printed with its SQLSTATE and message. An `INVALID RUN` ground of section 6 keeps precedence; a harness or environment failure remains `INVALID RUN`.
- **Role of row E:** mandatory (required) commit evidence when T1 is the survivor; supporting when T1 is the victim. Which transaction is the victim is not known beforehand, so both readings are always made.
- The times are those of the test process, not server commit times.

## 6. Classification **[PROPOSED]** except where D1, D2, D3, D4, D5 or D6 is cited

Applied **in this order**; the first row that applies decides. Everything not listed follows base 2.1 and 9.3.

| Order | Situation | Classification | Ground |
|---|---|---|---|
| 1a | A required synchronisation point not reached; run not according to procedure; server not verified as PostgreSQL 16 | `INVALID RUN` | base 2.1 row 1; decisions 65, 66 |
| 1b | E already exists before S opens | `INVALID RUN` | set-up not established **[PROPOSED]** |
| 1c | T1 ends with any error other than `40P01` | `INVALID RUN` | **K6B2-D2 [CONFIRMED]** |
| 1d | Row E exists after both ended and its `parse_status` is not `NO_INTENT` | `INVALID RUN` | **K6B2-D1 [CONFIRMED]** |
| 2a | Q-COMMENTS **before or after** the run failed (a failure of its Q-CONN counts as such, D4), **and** there is no deadlock or the cycle is a different one from the predicted cycle | `NO R RESULT` | **K6B2-D3, D5 [CONFIRMED]**; D4 |
| 2b | E does not exist (read after the run) although T1 returned without error, whatever the deadlock or cycle | `NO R RESULT` | **K6B2-D6 [CONFIRMED]** |
| 2 | All points reached, no deadlock | `NOT REPRODUCED` | base row 2 |
| 3 | A `40P01`, but the cycle cannot be determined | `NO R RESULT` | base row 3 |
| 4 | The cycle can be determined and is a different one from the predicted cycle | `NOT REPRODUCED` | base row 4 |
| 5a | Predicted cycle confirmed, and the survivor's marker is verified | `REPRODUCED` | base row 5a |
| 5b | Predicted cycle confirmed, the survivor observed not to have committed (for T1 this cannot arise through an error, which is row 1c) | `NOT REPRODUCED` | base row 5b |
| 5c | Predicted cycle confirmed, the survivor's commit not verified, or the marker query failed, before or after (E absent although T1 returned without error is row 2b) | `NO R RESULT` | base row 5c; decisions 33, 64, 65(d) |

**Reading of D1 (confirmed, D6):** "does not come out `NO_INTENT`" means that the row **exists** with another status (1d). A row that is **absent** although T1 returned without error is not that: it is `NO R RESULT` in every case (2b). The `INVALID RUN` rows keep precedence, and a cycle that was observed is still reported.

**Where Q-COMMENTS fails, before or after the run** (a failure of its Q-CONN included, D4), after the `INVALID RUN` rows: with no deadlock or a different cycle, row 2a (D3 and D5, confirmed); with a cycle that cannot be determined, row 3; with the predicted cycle confirmed and T1 the survivor, row 5c. With the predicted cycle confirmed and **T1 the victim**, E is never inserted, D1 does not apply and T2's marker (the order lines of C and Q-REVIEW) decides as in the base **[CONFIRMED, D6 (4)]**. Rows 1b and 1d need a reading that succeeded and shows E.

The test prints and does not classify; the report writer classifies by hand.

**What T1 returns** (expected `["duplicate","duplicate","new"]`, `noIntent` 1) is supporting evidence: recorded; a difference does not by itself change the classification.

## 7. Invariants and business state

As base 6 and 7 for K6b: I-AUDIT, I-STOCK, at most one order line for C. No invariant is added.

**Stated in advance:** with T2 as victim these three hold **trivially**: T2 rolls back, and T1 writes only E, with no order, stock or audit write. They say nothing about correctness under concurrent writes.

The state before S opens and after both ended, and the ids used by the set-up (printed **before** S opens), are on their own lines (base 3, O3 and O6).

## 8. Changes needed, when approved **[PROPOSED]**

- A **new** file `apps/api/test/concurrency/k6b2.repro.ts`. `k6.repro.ts` (blob `7f7a82c`) is not edited, so that K6b stays as run and the K6b-2 run executes no other scenario.
- No change to application code, schema, migrations, the shared helper or `TEST_STRATEGY.md`. If the helper turns out to need a change, stop and ask.
- No assertion that classifies. Technical checks only.
- `npm run test:concurrency` also picks up every `*.repro.ts`; the run uses a wrapper that names this file only.

## 9. Limits

- A result of K6b-2 is about the input `[D, C, E]`. It is **not** a result for the input `[D, C]` of K6b.
- E2 stays at PID and lock-type level; the evidence cannot tell this cycle apart from another cycle of the same lock type between the same two transactions.
- One forced interleaving: nothing about frequency or other interleavings.
- That T2 is again the victim is **[NOT RUN]**.
- Rows 1c and 1d mean that a defect showing itself as a T1 error or a wrong status in this variant gives no R result; it is reported, not classified.

## 10. Environment and run (to be filled; nothing approved)

| Item | Value |
|---|---|
| Commit, file hashes | to fill after the edit |
| PostgreSQL | target 16; the 16.16 binaries of `.local/pg16/` |
| Database | temporary `lsc_test_*`; `TEST_DATABASE_ADMIN_URL` and `PGOPTIONS` unset; guard unchanged |
| Wrapper | new, K6b-2 only, with the integrity checks of the K1a wrapper |
| Runs | one shake-down, declared not evidence; one main run; no repeat without approval; every run reported |

## 11. Approvals, each separate

| Step | Content | Runs anything |
|---|---|---|
| 0 | This draft: sections 0–9 | no |
| 1 | Write the test; `typecheck`, `eslint`; local commit, no push | no test |
| 2 | Shake-down | yes |
| 3 | Final PRE-RUN and wrapper, `--check` only | no |
| 4 | Main run, classified by hand | yes |

## 12. Open for the Founder

1. Name `K6b-2` and its standing as a variant (section 0).
2. Which parts of the base apply (section 1).
3. E: text, position and platform time (section 3).
4. Roles of the readings; Q-XMIN as supporting (section 5).
5. Recording SQL, parameters, connection and marks for the markers (section 5).
6. Classification table, in particular rows 1b and 5c and the reading of D1 (section 6).
7. A separate test file (section 8).

Not covered: acceptance of any evidence, K4–K6 as a package, citation in ADR-016, C tests, Phase 11, push.
