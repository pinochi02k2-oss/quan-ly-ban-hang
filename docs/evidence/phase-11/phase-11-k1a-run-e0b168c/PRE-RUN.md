# PRE-RUN — K1a only, commit `e0b168c`

**Status of this file as written: not approved. It authorises no run.** Whether it was approved later is recorded only in `APPROVAL.md` beside it; this file is not edited after an approval, so that its hash stays the approved one.

Written 2026-11-29 by the coding agent (step 3 of `phase-11-k1a-rerun-proposal.md`). Local, git-ignored. It changes no approval status of ADR-016, of any R evidence or of Phase 11.

## 0. What this file is, and its base

It is the definition of **one** further run of K1a, because K1a of the main run is `NO R RESULT` (`../phase-11-r-main-58a4d8a/CORRECTIONS.md`, C8).

**Base:** `BASE-PRE-RUN.md` beside this file, a byte copy of the PRE-RUN approved for the main run, SHA-256 `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90`. `docs/TEST_STRATEGY.md` section 6 stays the single source above both.

Criteria of the base that apply to K1a, unchanged: section 0; section 2 from its start up to, not including, 2.1; 2.2; 3 (O1–O7 and O9; not O8, and not the K4–K6 synchronisation points or predicted failure); 4 and 4.1–4.3 (K1a queries); 5, 5.1, 5.1.1, 5.1.2; 6 (K1a); 7 (K1a); 9 item 5, 9.1 and 9.3 (K1a); decisions 1–74 as far as they concern K1a. **Section 2.1 does not apply:** it holds the founder's criteria for K4–K6, and 2.2 says K1a does not use the `40P01` criteria.

This file replaces only: base section 1 and 1.1 (version, environment, runs, approval) by sections 2 and 3 below. It adds section 1. Statements of the base about the code at `f0bbd21` or about runs that did not yet exist describe their own time. The parts about K4–K6 do not apply.

## 1. Added by the founder's instructions after the base

| # | Content | Source |
|---|---|---|
| 75 | A query only inferred from the tested commit does **not** meet "with the query used" (base 5.1.2). K1a of the main run is therefore `NO R RESULT` (step 2) | founder: "Không đạt" |
| 76 | The edit of `k1a.repro.ts` of the proposal, section 2 including 2.3, is approved as step 1 and carried out in `e0b168c` (local commit, not pushed) | founder: "Duyệt bước 1" |
| 77 | **Q-CONN** is a query of K1a with the role **required** result evidence for L1, L2 and L3: if it fails for one of these links, the link has no recorded connection; in a run otherwise valid, `NO R RESULT` (the rule of decision 64, item (2)). A failure to check the client out of the admin pool is a harness failure: `INVALID RUN` (decision 60). A failed Q-CONN is not repeated | proposal sections 2.1 and 3, approved with "Duyệt bước 1" |
| 78 | One shake-down of K1a, declared beforehand as not evidence, carried out on `e0b168c` | founder: "Cho chạy thử" |
| 79 | This file and its wrapper are prepared, with `--check` only. This is not an approval to run | founder: "Làm bước 3" |
| 80 | Wrapper-integrity corrections, authorised and made in `run.sh`: an existing `logs/summary.txt` is rejected; the SHA-256 of `PRE-RUN.md` is verified; the integrity of the wrapper is verified without a self-referential hash (section 3.1). Not an approval to run | founder: review "required corrections before approval" |
| 81 | PRE-RUN clarifications, authorised: P4 requires both `S ROLLBACK returned` and `A ended`; P4 must precede Q-POOL; base section 2.1 is excluded for K1a; base sections 0 and 9.1 are included. Not an approval to run | founder: "Cho sửa" |

**Q-CONN**, on the same client as the reading it precedes:

```sql
SELECT pg_backend_pid() AS pid, current_user AS "user", current_database() AS database, current_setting('application_name') AS application_name
```

Q-CONN is also made before the reading "before S". That reading is not a link, so decision 77 gives its failure no effect on L1–L3.

**How the record of a reading is read.** Each of the four readings carries `link`, `sql`, `params`, `connection`, `sentAt`, `returnedAt` and `rows`. `sql` is the string that was sent; its columns and filters are those of Q-RESULT (base section 4). The admin connection has an **empty** `application_name`; it is identified by `pool: 'admin'`, PID, user and database, and its PID must differ from A's and S's.

P4 is, as in base 5.1.1: S's `ROLLBACK` has returned **and** A's call has ended. There is no single P4 mark: P4 is reached when both `S ROLLBACK returned` and `A ended` exist, at the later of the two by `seq`; their order between themselves is not fixed. `S ROLLBACK returned` alone is not P4. P4 not reached is judged by step 1 of base 5.1.2.

**How the order is read.** `marks` is one list written by the test process. **The order is given by `seq`; several marks can share one millisecond, so the times alone do not order them.** The marks are what the test process saw (sends and returns), not server commit times. The timing conditions of base 5.1.2 are judged from them:

| Link | Condition | Marks, by `seq` |
|---|---|---|
| L1 | before B starts, while A waits on S | `P1 observed`, `P2 update returned`, `L1 returned` before `B started`; no `S ROLLBACK issued` before it |
| L2 | after B ended, while A still waits | `B ended` before `L2 sent`; `L2 returned` before `K1a-P3 sent`; `K1a-P3 returned` before `S ROLLBACK issued`, with all five conditions of K1a-P3 |
| L3 | after P4 and Q-POOL | `S ROLLBACK returned` and `A ended` (together P4) before `Q-POOL sent`; `Q-POOL returned` before `L3 sent`; Q-POOL meets every criterion of base 5.1.1 |

A missing or differently ordered mark leaves the timing condition of that link not recorded; base 5.1.2 then applies as written.

## 2. Version under test and environment

| Item | Value |
|---|---|
| Commit | `e0b168cb8d43be674cb87f30d144b2e3f8e94e1f` (local, not pushed). Differs from the main run's `58a4d8a` in `apps/api/test/concurrency/k1a.repro.ts` only |
| Uncommitted files | `apps/web/next-env.d.ts`, `package.json` (adds `allowScripts`); not part of the tested code; their diff is printed in the log header |
| PostgreSQL | target PostgreSQL 16; binaries `postgres (PostgreSQL) 16.16`; `server_version` is printed by the run and must be 16 (decisions 65, 66) |
| Node | v24.22.3 |
| Binary package | `@embedded-postgres/windows-x64` 16.16.0-beta.19 in `.local/pg16/`; package SHA-256 `77dd8768251d210428309a57c5619be138fbb9c8b59f8ba2358e9e13394fd94a`; `postgres.exe` `b2c24e922b8f9598ddae1ca1a056c5143a8c62087d94ab3dd76dc06f811e621f`; checked by `run.sh` |
| Wrapper `run.sh` | its body hash is recorded in section 3.1 |
| Target database | harness embedded cluster from those binaries, temporary `lsc_test_*`; `TEST_DATABASE_ADMIN_URL` and `PGOPTIONS` unset; guard unchanged |

### 2.1 Files locked (blob or tree at `e0b168c`)

| File | Blob | Against `58a4d8a` |
|---|---|---|
| `apps/api/test/concurrency/k1a.repro.ts` | `6a1bdff` | **changed** (was `ed6311d`) |
| `apps/api/test/support/concurrency.ts` | `76bc226` | same |
| `apps/api/test/support/harness.ts` | `ec7019c` | same |
| `apps/api/test/support/world.ts` | `26f5347` | same |
| `apps/api/test/support/flows.ts` | `a491c16` | same |
| `apps/api/test/support/global-setup.ts` | `77a9060` | same |
| `apps/api/vitest.concurrency.config.ts` | `900d978` | same |
| `apps/api/package.json` | `deebaa1` | same |
| `apps/api/tsconfig.json` | `2aea9b3` | same |
| `apps/api/tsconfig.test.json` | `d6c991b` | same |
| `tsconfig.base.json` | `a1ea425` | same |
| `package.json` (committed) | `7d604a7` | same |
| `package-lock.json` | `8f4df91` | same |
| `.nvmrc` | `a45fd52` | same |
| `apps/api/src` | `c282383` | same |
| `packages/db` | `3c2a92a` | same |
| `packages/db/src/embedded.ts` | `1252411` | same |

## 3. The run

| Item | Value |
|---|---|
| Runs | **one** main run of K1a: `run.sh --run`, which runs `k1a` only and refuses an existing log. No repeat without the founder's approval; every run is reported (decision 73) |
| Shake-down | carried out on `e0b168c` (decision 78), `../phase-11-k1a-shakedown-e0b168c/DECLARATION.md`; not evidence; log form complete; nothing classified |
| Evidence | `logs/k1a.log` and `logs/summary.txt` in this directory |
| Classification | by hand, by the report writer, in a `REPORT.md` here. The test labels nothing; its exit code is not an R result |
| Relation to the main run | the main run's logs, `REPORT.md` and `CORRECTIONS.md` stay as they are. A result here is a result of `e0b168c`; it does not replace the record of `58a4d8a` |
| Hypothesis | that of the base for K1a (sections 2.2, 5, 5.1) |

### 3.1 Wrapper

`run.sh` is a copy of the main run's wrapper (`a1ff6d96d0070677aade18aaac0e6a074236af3ad8a3105b37bc7012b3389775`) with the header comment, directory, commit and file list changed, and these checks added before `--check` or `--run` does anything else with the run: it is the `run.sh` of this directory; this file has the hash written in its `PRERUN_SHA` line; its own body has the hash below; `logs/summary.txt` does not exist (as already for the log).

The body is `run.sh` without its one `PRERUN_SHA=<64 hex digits>` line, so that neither file has to contain its own hash:

Wrapper body SHA-256: `18df2ac6554208294130e142010f557f6e8ceeda3b6edf72d00fabda5bda8f93`

The hash of the whole `run.sh` is not written here, because that file contains the hash of this one. The founder's approval names both full hashes and `APPROVAL.md` records them.

## 4. Approval and open points

**To run, the founder approves:** this file by its SHA-256, together with the wrapper, for one main run of K1a.

**Not included in such an approval:** acceptance of any evidence, citation in ADR-016, C tests, Phase 11, push, a repeated run.

**Still pending, not decided here:** whether points a and k of the base are recorded as closed; point f; a decision row for the second shake-down of the main run; the remedy for K6b; points e, h and l.
