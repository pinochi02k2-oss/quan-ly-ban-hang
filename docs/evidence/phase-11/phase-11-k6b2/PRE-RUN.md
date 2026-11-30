# PRE-RUN — K6b-2, main run, commit `cad5718`

**Status of this file as written: not approved. It authorises no run.** Whether it was approved later is recorded only in `APPROVAL-RUN.md` beside it; this file is not edited after an approval, so that its hash stays the approved one.

Written 2026-11-29 by the coding agent (step 3 of `PRE-RUN-10-12.md`). Local, git-ignored. It changes no approval or acceptance status.

## 1. Content that applies, unchanged

This file adds the values of section 10. It restates no criterion.

| Content | File | SHA-256 | Approval record |
|---|---|---|---|
| Sections 0–9 (variant, D1–D6, set-up, readings, classification, invariants, limits) | `PRE-RUN-DRAFT.md` | `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a` | `APPROVAL.md` (`eff25581163cf05fd4958640f282cc1d3886aef6f6ee5dddf5c19f1338f30a28`) |
| Sections 10–11, and K6B2-D7 in section 12 | `PRE-RUN-10-12.md` | `de930eed56a0064d6f0928db02ead78da355c6fc097351d7b1f379dd9bcdf457` | `APPROVAL-10-11.md` (`37c9373201ff0a33c4434bd31740d9694e4ece505fa83ffa805d538c9363ea9d`) |
| Base referred to by those sections | `../phase-11-r-main-58a4d8a/PRE-RUN.md` | `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90` | its own run approval |

`docs/TEST_STRATEGY.md` §6 stays the single source above them. Status words inside those files ("DRAFT", "PROPOSAL", "[PROPOSED]" in the approved sections) describe the time of writing; `[INFERRED]` and `[NOT RUN]` still hold.

## 2. Values of section 10

### 2.1 Version under test and environment

| Item | Value |
|---|---|
| Commit | `cad57187e62ec16a86b817cd7829225b125342cc` (local, not pushed). Differs from `e0b168c` by one new file, `apps/api/test/concurrency/k6b2.repro.ts` |
| Uncommitted files | `apps/web/next-env.d.ts`, `package.json`; not part of the tested code; their diff is printed in the log header |
| PostgreSQL | target 16; binaries `postgres (PostgreSQL) 16.16`; `server_version` is printed and must be 16 |
| Binary package | `@embedded-postgres/windows-x64` 16.16.0-beta.19 in `.local/pg16/`; package SHA-256 `77dd8768251d210428309a57c5619be138fbb9c8b59f8ba2358e9e13394fd94a`; `postgres.exe` `b2c24e922b8f9598ddae1ca1a056c5143a8c62087d94ab3dd76dc06f811e621f`; checked by `run.sh` |
| Node | v24.22.3, printed in the log header |
| Database | harness embedded cluster from those binaries, temporary `lsc_test_*`; `TEST_DATABASE_ADMIN_URL` and `PGOPTIONS` unset; guard unchanged |

### 2.2 Files locked (blob or tree at `cad5718`)

| File | Blob | Against `e0b168c` |
|---|---|---|
| `apps/api/test/concurrency/k6b2.repro.ts` | `9e07c16` | **new** |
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

### 2.3 The run

| Item | Value |
|---|---|
| Runs | **one** main run: `run.sh --run`, which runs `k6b2` only and refuses an existing log or `summary.txt`. No repeat without the Founder's approval; every run is reported (decision 73) |
| Shake-down | carried out once on `cad5718`, `../phase-11-k6b2-shakedown-cad5718/DECLARATION.md`, log SHA-256 `d90585e87f711f9835be24c4f3cb046ef1ecc699300b8b40d82928512fd80969`; not evidence. Only the form of its log was checked: no marker value, parse status or victim was read to judge the scenario |
| Evidence | `logs/k6b2.log` and `logs/summary.txt` in this directory |
| Classification | by hand, by the report writer, section 6 of `PRE-RUN-DRAFT.md` with K6B2-D7, in a `REPORT.md` here. The exit code is not an R result |

### 2.4 Reading the record

- Each marker reading carries `name`, `sql`, `params`, `connection` (pool `admin` and the Q-CONN row), `sentAt`, `returnedAt`, `rows`. A failed query appears as `measured: false` with its error, and a `NOT MEASURED` line.
- The record of the run is the line `[K6b-2]` that holds `marks`; the ids and the state before and after are on their own lines.
- The order of the steps is read from `seq`. The times are those of the test process, not server commit times.

## 3. Wrapper

`run.sh` is a copy of the wrapper of the K1a run (`8cf52c27675100a8ac3fe39b9f35c66b2e715189868f18dc56284fb9d26782d6`) with the header comment, directory, commit and file list changed. Before it does anything else with the run it checks: that it is the `run.sh` of this directory; that this file has the hash written in its `PRERUN_SHA` line; that its own body has the hash below; HEAD; that the tested code equals HEAD; the binary package and executables; that no log and no `summary.txt` exists.

It does **not** check the hashes of the three files of section 1; they are checked by hand before the run and recorded in `APPROVAL-RUN.md`.

The body is `run.sh` without its one `PRERUN_SHA=<64 hex digits>` line, so that neither file has to contain its own hash:

Wrapper body SHA-256: `ded00b9c951e57ca75482209b7ec09ed779ccd97cb2264cd7608818030bb5d08`

## 4. Approval

**To run, the Founder approves:** this file by its SHA-256 together with `run.sh` by its SHA-256, for one main run of K6b-2.

**Not included in such an approval:** acceptance of any evidence, K4–K6 as a package, citation in ADR-016, C tests, Phase 11, push, a repeated run.
