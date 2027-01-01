# Task Record — Phase 12 accepted, with the design of 11.I

Date: 2027-01-01. Branch: `docs/phase-12-acceptance`, on top of `fix/test-helper-same-order` (PR #175), which has `main` at `830c119` in it. Documentation only: no code, no migration.

## Approval
The [Phase 12 report](../phase-12/PHASE_12_REPORT.md) §8 asks seven questions. An answer to the first four accepts the phase. The founder was asked "Anh đồng ý cả bốn câu nghiệm thu Phase 12 không?" and answered **"1, 2, 3, 4 đồng ý"**.

- **What the founder had:** the report, and a text in Vietnamese with the same four questions, the ten questions of the [design of 11.I](../phase-12/STEP_11I_DESIGN.md) as a table, and the four text changes C-1 to C-4. That text says that the English one counts if the two differ. The message with it pointed to two rows of the table: an order loses the buyer's data after six months even if the shop owes the buyer money (question 7), and the first real shop waits for the steps I1 and I2 (question 9).
- **Covered by the answer:** the phase as built, PR #154 as built, the move of eight rows of the gate, the ten answers of the design, and the four text changes of ADR-016.
- **Not covered:** the questions 5 to 7 (LO-3, correcting ADR-016 where it is out of date, a plan for the next phase), any code of 11.I, any deployment, any schedule, the R-13 switch, and the merge of this branch.

## What changed
- **Report:** its status, and §10 with each answer and its effect. §1 to §9 stay as they were written.
- **Design of 11.I:** its status, and the wording about the decision in §1, §12 and §13. No rule changed.
- **ADR-016:** the four accepted changes, in §3.8 in place, marked `11.I-C1` to `11.I-C4`. The ADR already had other points called C-1 to C-4. New §3.11 lists them. Part 18 of its [appendix](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md) keeps the question, the answer and the replaced text.
- **`TEST_STRATEGY.md`:** LCK-13 to LCK-19 and the last part of CV-08 belong to step I2 of 11.I. The words of LCK-15, 16 and 17 follow the new text of the ADR.
- **`DEPLOYMENT_AND_OPERATIONS.md`:** backups are kept for at most 30 days (§5; `DATABASE_DESIGN.md` §6 as well). What a shop does until the step is built is no longer an open question (§9, point 10). I1, I2 and I3 stand in the list of what comes before the first production deployment (§10).
- **`SECURITY_AND_PRIVACY.md` §5:** the design is accepted, and the owner of a shop may read old versions too, once step I1 is built.
- **`COUNSEL_DECISIONS_T10_O26_ROUND2.md`:** a dated note that names the later answers which go further than the decisions of 2026-12-04. Those keep their text.
- **`FOUNDER_DECISIONS_NON_CODE.md`:** the seven open points for counsel (A2), and the terms of service that the founder writes (A6, new).
- `STEP_11H3_PLAN.md` (D-11 is accepted), `PHASE_12_PLAN_PROPOSAL.md` (the phase is accepted), `PROJECT_STATUS.md`, `HANDOFF.md`.

## Where the documents say more than the answer
1. **ADR-016, the note below the table of §3.8:** the lock against changes of an order keeps its rule. C-2 speaks only of the reason that an erasure gives, and the design (§6) makes its one use case a named exception from that lock.
2. **ADR-016, the end of §3.11:** the last day of the design (answer 7) is not in the text of §3.8. Two sentences there are absolute: an erasure does not touch a carrier-locked order, and such an order is not modified at all. The founder accepted the last day, but it is not among the four text changes. So §3.11 points to it, and §3.8 stands as it was.
3. **"No backup of any kind".** The answer is "at most 30 days". The plan for production names snapshots, the log for a point-in-time recovery and deleted files in the object store. The sentence covers all of them, because a buyer is told one day for all backups. Staging keeps its backups for 14 days.

## Tests actually executed
- The eight test files that read documents (`confirm-series`, `docs`, `late-waybill-keep`, `reconciliation-lists`, `resolution-status`, `restore-drill-one06`, `submission-channel`, `temp-shadowing-runtime`): 119 passed, 0 failed (195 s), on a disposable PostgreSQL 16.16 with all 69 migrations, after the findings of the review were worked in. `docs.test.ts` ran once more on the final text: all passed.
- `git diff --check`: nothing found.
- Not run: the full suites on this machine, because no code changed. They run on CI. `npm run db:verify-migrations` was not run; an agent may not.

## Review
One read-only review by a second agent (Sonnet), which compared every change with the report, the design and the ADR. The corrected text was not reviewed again.
- **Worked in:**
  - ADR-016 said that no Founder Decision changes. That hid the last day; now §3.11 names it.
  - The note beside the decisions of 2026-12-04 let it look as if an order could be held back because it is not settled.
  - §10 of the report read as if all seven questions had been put in Vietnamese, and had two different "question 6".
  - In the runbook "§10" could be read as a section of the design.
  - The seven points for counsel stood there as if all of them blocked the first buyer. Nobody has decided that.
  - The rest was wording.
- **Not followed:** the review read decision 1 of 2026-12-04 as if LSC erased also when the shop refuses with a reason. The sentence is "if the seller does not answer or refuse with a reason within 48 hours", so a refusal with a reason stops it. §5 of the design says the same.
- It found nothing that claims an answer to the questions 5 to 7, and no old sentence that still calls the phase or the design open. The replaced text in the appendix is word for word.

## Found on the way, not changed
1. ADR-016 §3.8 does not know the last day, see above. Its sentence that an erasure is due "when an open order closes" is older than the design too: the day of each kind of order is in §4.1 and §4.2 of the design. LCK-14, 18 and 19 follow the old words. §13 of the design says that the plan of step I2 brings them in line.
2. ADR-016 still says that nothing in it is implemented, that proofs are due which have been made, and how confirming by hand was before. That is question 6 of the report, which is not answered.
3. `DISCOVERY_AND_ARCHITECTURE.md` still names 35 days for snapshots. It is superseded and kept for history.

## Follow-ups
1. The questions 5 to 7 of the report.
2. If the founder wants a next phase: its plan, as a proposal. I1 and I2 of 11.I come first in it, because the first real buyer waits for them.
