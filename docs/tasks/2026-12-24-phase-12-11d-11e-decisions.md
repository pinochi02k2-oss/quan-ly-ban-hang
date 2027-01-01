# Task Record — Phase 12: the founder's nine decisions for 11.D and 11.E

Date: 2026-12-24. Branch: `docs/adr-016-11d-11e`, from `main` (`0b226b6`). Documentation only: no code, no migration.

## Approval
The founder was asked "Anh đồng ý cả chín đề xuất cho bước 11.D và 11.E?" and answered **"Đồng ý cả chín"**. The nine points are the five of [STEP_11D_PLAN.md](../phase-12/STEP_11D_PLAN.md) §1 and the four of [STEP_11E_PLAN.md](../phase-12/STEP_11E_PLAN.md) §1. Question and answer are quoted in Part 16 of the [history appendix](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md).

**Not covered by the answer:** LO-3 of the lock proposal, the notes in ADR-016 §6 about repaired deadlocks, the ten questions of 11.I, any deploy, and the R-13 switch.

## What changed
- **ADR-016:** twenty-five changes, worked into the text where they belong and marked `11.D-A1` … `11.D-A10` and `11.E-B1` … `11.E-B15`. The plans call them A-1 … A-10 and B-1 … B-15; A-1 … A-7 were already taken in the ADR. A new §3.10 lists them with the other decisions.
- **History appendix, Part 16:** the question, the answer, and the replaced passages as they were.
- **[ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md)** (new): LO-1 with its three fixes, and LO-2. LO-3 is named as not decided. It is in the ADR index.
- **`docs/TEST_STRATEGY.md`:** the words of thirteen rows that nobody has written yet follow the ADR (CV-07, 09, 13, 18; CNF-01, 29, 30; LCK-05; CHG-01, 04, 06, 10, 11), and LOR-01 … LOR-12 are new. STP-08 has run with the lock of today; its words change together with the code (step 0 of 11.D).
- **The four plan documents:** their status lines, and the answers in §7 of the lock proposal.
- `PROJECT_STATUS.md` and `HANDOFF.md`, also for the merge of PRs #146, #148 to #153 and #155 to #158.

## Where the ADR says more than the accepted tables
Each of these follows from a decision or from the plan that holds it, and the ADR names the source.
1. **Policy heads instead of policy rows.** The lock proposal lets a flow that can create an order lock the policy **rows**. ADR-023 says the **heads**, because they exist by then (step 1 of 11.D, before LO-1), and because they also cover a policy that was never approved. The plan that the founder accepted already says so (step 2, point 1).
2. **When refunds are possible again during a cancellation.** U-1 names two ends of the block. B-1, B-3 and B-6 need three more: a request that is withdrawn, a sending that failed for certain, a parcel that came back. The wording is that of the 11.E plan (E2, point 6). Without it these requests could never end while the shop holds money.
3. **Two older points of ADR-016 were brought in line:** the lock mode of OD-6 (it was "not decided", 11.D-A7 decides it), and O-14, whose rule contradicted the order of R-10 since 11.B.10.

## How it was tested
- Documentation tests (`docs.test.ts`: environment keys, ADR index, links, commands): **4 passed, 0 failed** (disposable PostgreSQL 16.16, 60 migrations). `git diff --check`: clean.
- Nothing else was run: no code changed. CI runs the whole suite on the pull request.

## Review
A second agent (read only) compared the texts with the accepted tables, the proof, the lock proposal and the code: **"Ready with fixes"**, one blocker, four important and thirteen minor findings. Each was checked against the accepted text and worked in:
- **Blocker:** the end of the refund block (point 2 above), in ADR-016 and in CHG-11.
- **Important:** how the three gaps of LO-1 were found; that the first fix of LO-1 was never tried with the policy heads; three rules of B-9 about a change that were only in the plan; the rare deadlocks that stay.
- **Minor:** conditions that were left out, two differences from the SQL that was tested, one duty that nobody had decided (removed), what is built already (the import order of PR #150), three contradictions, one missing old sentence in Part 16, and the number of rows above.

A script then compared the ADR before and after: every sentence that is gone stands in Part 16, or in the new text with an addition.

## Found on the way, not changed
1. The introduction of ADR-016 still says that nothing in it is implemented, and `TEST_STRATEGY.md` §2.6 calls the ADR "Proposed" and says that none of its rows is written. Both are out of date: 11.A to 11.C, 11.G and a part of 11.F are built.

## Follow-ups
1. Step 0 of 11.D, then steps 1 to 5, each with its own Task Record.
2. Steps E1 and E2 of 11.E, which can run beside steps 0 to 3.
