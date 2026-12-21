# Task Record — Phase 11 acceptance recorded; Phase 12 plan proposal

## Plan
On 2026-12-21 the coordinating session relayed the founder's answer to the checklist of `PHASE_11_REPORT.md` §8: "Nghiệm thu theo đề xuất", which means 1 yes, 2 (a), 3 yes, 4 yes, 5 yes, 6 yes. It asked for four things on the same branch: record the acceptance; update `FOUNDER_DECISIONS_NON_CODE.md` D5; draft a plan proposal for the next phase covering 11.C–11.I; and get a review. Documentation only.

## What changed
- `docs/phase-11/PHASE_11_REPORT.md`: the status line now says accepted, and a new §10 records the founder's words and each answer with its effect.
- `PROJECT_STATUS.md`:
  - Phase 11 (11.A + 11.B) is accepted 2026-12-21;
  - 11.C–11.I move to Phase 12, which has a new tracker row "plan proposed, not approved";
  - the late-waybill build may start;
  - founder action 8 is updated.
- `docs/FOUNDER_DECISIONS_NON_CODE.md` D5: the list screens were built by PR #117, and the late-waybill build starts now (item 5).
- New `docs/phase-12/PHASE_12_PLAN_PROPOSAL.md`: scope per part with its state in the code, order of work, decisions Q1–Q10 with proposed answers, risks R1–R7, assumptions, acceptance criteria. It is marked a proposal awaiting founder approval. It says the late-waybill build runs separately.

## Checked against the code (for the proposal)
- `RejectPayment` has no recorder check (`apps/api/src/modules/payments/application/use-cases.ts:145–163`). `VerifyPayment` (`:126`) and the reconciliation confirm path (`reconciliation.ts:246`) do have one.
- CSV comments are imported with `isSimulated: false` (`apps/api/src/modules/live/application/use-cases.ts:210`).
- No migration or source file has `content_version`, `change_request` or `CANCEL_AFTER_SUBMISSION`.
- §2.6 row counts by prefix: CV 19, CNF 30 (1 partly executed), LCK 19, CHG 14, RVW 4, SOD 8, all others planned; X-1 rows ROL-30…34 and ROL-37…39 are planned.
- `queue:replay` (`apps/api/src/cli/queue-replay.ts`) and `dead-letters.ts` exist.

## Phase numbering
`docs/` has no `phase-12` folder, and no document uses "Phase 12". `PROJECT_STATUS.md` numbers phases up to 11, so Phase 12 does not clash with anything.

## Local CI
Documentation only. A script checked the relative links of the four changed documents with the rule of DOC-03, and none is broken. `npm run ci` was not run.

## Reviews
- **First Sonnet review:** stopped without a result when the session process exited.
- **Coordinator update (2026-12-21):** PRs #119, #120, #122 and #123 were merged after the first commit, and the report and `PROJECT_STATUS.md` now name them. #124 was open at the time.
- **Second Sonnet review** (read-only, separate context):
  - **HIGH:** #124 had been merged meanwhile (`90706bb`), and all 19 LWK rows are ✅ on `main`. Fixed everywhere: report §3 and §10, `PROJECT_STATUS.md`, D5, and the proposal intro, R4 and Q6.
  - **MEDIUM:** the older report lines (§2.4, §7 items 5 and 7) contradicted the acceptance. They are now marked superseded or resolved, and the status line says §1–§9 predate §10.
  - **LOW, fixed:**
    - 11.F part 1 is split from the `content_version` bump;
    - SOD-R07 is named for refunds;
    - Q7 defines H-6;
    - Q8 names the counsel topics;
    - Q9 is a yes/no and says the §2.6 gate comes back;
    - Q10 is explained;
    - the CI line in `PROJECT_STATUS.md` is dated "as of the report".
  - **Confirmed by the review:**
    - §10 matches §8 with no overclaim;
    - the merge hashes of #119, #120, #122 and #123 are right;
    - the scope matches the plan;
    - the code claims and the test row counts are right.

## Limits
- The founder's words were relayed by the coordinating session, not read by this session from the founder.
- The proposal adds no design decision. Its Q1–Q10 answers are proposals.
