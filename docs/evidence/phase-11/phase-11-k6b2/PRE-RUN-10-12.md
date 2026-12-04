# PRE-RUN K6b-2 — proposed sections 10–12

**Status: PROPOSAL, NOT APPROVED. It authorises no edit of a test, no run, no commit and no push.** Written 2026-11-29 by the coding agent on the Founder's instruction. Local, git-ignored.

It replaces, as a proposal, sections 10–12 of `PRE-RUN-DRAFT.md`. That file is not edited: sections 0–9 of it, SHA-256 `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a`, are approved (`APPROVAL.md`) and this file changes nothing in them. Where this file and those sections differ, those sections apply.

## 10. Environment and run (nothing approved to execute)

| Item | Value |
|---|---|
| Content basis | sections 0–9 of `PRE-RUN-DRAFT.md`, SHA-256 `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a` (`APPROVAL.md`) |
| Commit, blob and tree hashes | to fill after step 1; `apps/api/src` and `packages/db` must equal those of `e0b168c` |
| Files changed against `e0b168c` | `apps/api/test/concurrency/k6b2.repro.ts` only (new) |
| Uncommitted files | `apps/web/next-env.d.ts`, `package.json`; not part of the tested code; their diff is printed in the log header |
| PostgreSQL | 16.16 binaries of `.local/pg16/`, package and executable SHA-256 checked by the wrapper; `server_version` printed and must be 16 |
| Node | v24.22.3 |
| Database | temporary `lsc_test_*`; `TEST_DATABASE_ADMIN_URL` and `PGOPTIONS` unset; guard unchanged |
| Wrapper | new `run.sh` naming `k6b2` only; it checks its own PRE-RUN hash, its own body hash, HEAD and the binaries, and refuses an existing log or summary |
| Evidence | `logs/k6b2.log` and `logs/summary.txt` in `.local/reports/phase-11-k6b2/` |
| Runs | one shake-down, declared beforehand as not evidence, in its own directory; one main run; no repeat without approval; every run reported (decision 73) |
| Classification | by hand, section 6; the exit code is not an R result |

### 10.1 What the test must do to meet sections 5–7

- Write its own SQL for every marker reading, so that the string sent can be recorded; the shared helper is not changed:
  - Q-COMMENTS (D, C, E), with Q-CONN before it, as in section 5.1;
  - the order lines of C: `SELECT count(*) AS n FROM order_items WHERE tenant_id = $1 AND source_comment_id = $2`
  - Q-REVIEW: `SELECT id, kind, status FROM review_queue_items WHERE tenant_id = $1 AND comment_id = $2 ORDER BY created_at`
- Run Q-CONN (the statement of section 5.1) on the same client immediately before **each** reading of a T2 marker too; no retry (K6B2-D7, section 12).
- Record `sql`, `params`, `connection`, `sentAt`, `returnedAt` and `rows` for each; no retry.
- Print a list of marks ordered by `seq`.
- Print the ids before S opens, and the business state before and after, on their own lines.
- Read Q-XMIN after both transactions have ended.
- Assert nothing that classifies.

## 11. Approvals, each separate

| Step | Content | Runs anything |
|---|---|---|
| 0 | Content of sections 0–9: **APPROVED** (`APPROVAL.md`) | no |
| 1 | Write `k6b2.repro.ts`; `typecheck`, `eslint`; local commit, no push | static checks only |
| 2 | Prepare a shake-down wrapper and declaration; one shake-down | yes |
| 3 | Final PRE-RUN with the values of section 10, and the main wrapper; `--check` only | no |
| 4 | One main run, classified by hand | yes |

If the code changes after step 2, say so before step 4.

## 12. Open for the Founder

1. Approval of sections 10 and 11.

**Decided by the Founder after sections 0–9 were approved:**

| # | Decision | Founder's words |
|---|---|---|
| K6B2-D7 | A failure of Q-CONN before a marker reading of T2 (the order lines of C, Q-REVIEW) is treated as a failure of that marker reading under the base rules | "Theo quy tắc gốc", answering "Q-CONN lỗi ở lần đọc marker của T2 tính như marker đó lỗi theo quy tắc gốc chứ?" |

Under the base rules that marker is required when T2 must survive (T1 receives `40P01`): with the predicted cycle confirmed the run is then `NO R RESULT` (section 6, row 5c). Otherwise the classification does not change. The `INVALID RUN` grounds keep precedence. **K6B2-D3 and D5 stay limited to Q-COMMENTS.** The table of section 6 needs no change. D7 was given in the conversation; this file is its first written record.

**Settled by sections 0–9 and no longer open:** the name and standing of K6b-2; the inherited parts of the base; E; the roles of the readings and Q-XMIN; what a marker reading records; the classification table; the separate test file.

**Not covered:** acceptance of any evidence, K4–K6 as a package, citation in ADR-016, C tests, Phase 11, push.
