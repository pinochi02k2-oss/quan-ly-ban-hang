# Corrections to REPORT.md — K1a main run, PostgreSQL 16.16, commit `e0b168c`

**Status: DRAFT, internal, not approved.** Written 2026-11-29 by the coding agent, who also wrote the tested code, ran it and classified it. It is not an independent review.

- It adds to `REPORT.md` (SHA-256 `0fa7c3abab1163884af96160db1b33bbf4bec15d96b24301c9966b7f3bd30129`). `REPORT.md`, `PRE-RUN.md`, `BASE-PRE-RUN.md`, `APPROVAL.md`, `run.sh` and the logs are not edited.
- It changes **no R result**: K1a stays `REPRODUCED`, attribution to A and B `INFERRED`. It accepts no evidence and changes no criterion.
- No scenario, test or database query was run to write it. Sources: `logs/k1a.log` (SHA-256 `24ade8dc5b5a79acc3f657e5e49e9063ba6a7f5a743ad9ef9ad88512e3733581`), the code at `e0b168c`, migration `0027`, the base PRE-RUN and the shake-down declaration.

## C1. When Q-TA and the `PGOPTIONS` check were made (adds to `REPORT.md` sections 3 and 4)

Decision 56 requires part (a) to be checked after set-up and before S opens.

| Matter | Level |
|---|---|
| The values returned by Q-TA1–Q-TA4 and whether `PGOPTIONS` was set | read from the log |
| That they were taken after set-up and before S opened | **from the code**: at `e0b168c`, `k1a.repro.ts` line 100 calls the checks and line 117 opens S. The log holds no time, mark or SQL text for them |

**Founder decision (2026-11-29, in the conversation).** Asked whether the order in the tested code is enough to show that Q-TA ran after set-up and before S opened, the founder answered **"Coi là đủ"** (it is enough). Steps 1 and 2 of the classification are therefore not reopened. The decision concerns this timing only; it does not change the earlier decision on "query used" for L1–L3.

The list of marks in `PRE-RUN.md` has none for these checks. That is a gap of the run definition written by the agent.

## C2. How the interleaving was forced (qualifies `REPORT.md` section 2)

`REPORT.md` speaks of "a worker whose lease had expired". To be read as follows:

- The lease **did not expire by the passage of time**. The test set `lease_until` into the past with an `UPDATE` of one row through the admin connection (P2, `k1a.repro.ts` line 151; approved by decision 72).
- A was **held artificially** inside its carrier call by an uncommitted `carrier_sim_orders` row of S with the same client order code.
- The result therefore shows what happens **when** a lease has lapsed while the call is still running. It says nothing about how often or whether that arises in operation.

## C3. An invariant that holds by construction (qualifies `REPORT.md` section 6)

"At most one `SUCCEEDED` row for the item" **cannot be violated** here: `carrier_batch_results` has `UNIQUE (tenant_id, export_item_id)`, so there is at most one row for the item, and also a partial unique index on `SUCCEEDED` rows (migration `0027`). The record "holds (1)" says nothing about the overwrite or about concurrent safety.

The same applies to that invariant in `REPORT.md` section 5 of the main run (`58a4d8a`). That file and its corrections are **not** edited here.

## C4. The shake-down run (adds to `REPORT.md` section 7; decision 73; not evidence)

| Item | Record |
|---|---|
| Approval | founder, in the conversation: "Cho chạy thử" (step 2 of the proposal); recorded as decision 78 |
| Declared before the run | 2026-11-29T14:28:07Z, `../phase-11-k1a-shakedown-e0b168c/DECLARATION.md` |
| Commit | `e0b168c`, the commit of the main run |
| Technical record | wrapper exit 0, 1 test passed, server 16.16, no `NOT MEASURED`, no `NOT REACHED` |
| Log SHA-256 | `1ea6ab5113ccc9016ce0ce291e0e185cc294b5f3fadd3cb970966c397f708868` |
| Classification | none; no value of L1–L3 was compared |

## C5. Order of the last readings (deviation from the sequence table, base section 5.1.1, step 14)

The table lists "B2; Q-SIM; Q-SIMS; invariants; Q-AUDIT; business state". The code read Q-SIM, the count of `SUCCEEDED` rows, Q-AUDIT, then B2, then Q-SIMS. The table states that it adds no criterion, and the requirement of base section 4.1 for B2 (after P4 and after Q-POOL) was met. These readings are supporting, supplementary or invariant readings.

## Unchanged from `REPORT.md`

- The deviation from O3/O6 form it records (set-up ids printed only in the final line).
- The main run's K1a (`58a4d8a`) stays `NO R RESULT`.
- Nothing is accepted. Citation in ADR-016, C tests, Phase 11 and push are not approved.
