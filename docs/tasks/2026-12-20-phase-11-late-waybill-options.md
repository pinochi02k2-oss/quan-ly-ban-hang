# Task Record — hold decision "keep the late waybill": options

## Plan
On 2026-12-20 the coordinating session asked for a decision document for the founder on `FOUNDER_DECISIONS_NON_CODE.md` D5 ("keep the late waybill"). The work is design only: no code, no migration, no ADR edit. The founder had asked for several agents that compare options and critique each other before he decides.

## Method
- Two separate designers (subagents A and B) each wrote one option in full:
  - A corrects R1 itself on the carrier row;
  - B leaves carrier rows untouched and adds an adoption record and an adoption-origin shipment.
- Each then critiqued the other's option against the code, and each answered the critique.
- The chair compared the two and wrote the document.

## What changed
- New `docs/phase-11/LATE_WAYBILL_OPTIONS.md`: the problem, both options with critiques and answers, a comparison, what the founder would approve, the recommendation (option B), and Q1–Q12.
- This Task Record.
- No code, migration, ADR, `HANDOFF.md` or `PROJECT_STATUS.md` change.

## Local CI
Documentation only; not run.

## Reviews
- **Debate.** Each designer critiqued the other's option and answered the critique. Accepted points were folded in before the comparison (for example: A dropped its new status `SUPERSEDED`; B dropped its `xmin` checks).
- **Sonnet, read-only, against the code and the ADRs:** "Ready with fixes". Every file:line reference checked out, including that the SHD-08 regex lets a `_v2` name pass. Five MEDIUM findings, all fixed:
  - B was said to meet BL.1 "literally"; it meets it only in part (PR-1 limited in v1, `result_id` made nullable, H-6 and D5 amended);
  - `last_sent_at` does not prove a send, because `markSent` runs before the call; the rule now requires an uncertain row or a lookup;
  - `STAFF_ATTESTED` is not an RC-5 grade; it is now `OPERATOR_STATEMENT`, and Q3 states the exception to "verified";
  - who enters `cod_accepted` was not said;
  - the report has no structured waybill field.
- LOW findings fixed: the AI.1/BK citation, the MR2 wording, the preflight file, the reader-list caveat, the `worker.ts` path, "verified" changed to "read from the code", the gate on persistent databases.
- Second review of the revised text: not run.

## Founder decision and amendment proposal (2026-12-21)
- **The decision.** The founder answered "Làm theo đề xuất đi", relayed by the coordinating session: option B, and Q1–Q12 as recommended. It is recorded in:
  - `LATE_WAYBILL_OPTIONS.md` (status line, §8a);
  - `FOUNDER_DECISIONS_NON_CODE.md` D5.
- **The amendment text.** New `docs/phase-11/ADR-016_LATE_WAYBILL_AMENDMENT_PROPOSAL.md` holds K-1 … K-8. It is a proposal: ADR-016 itself was **not** edited, and the founder approves the text separately. No code (Q12: building waits for the acceptance of Phase 11).
- **Sonnet review, read-only:** "Ready with fixes". It checked the cited facts and found no collision of the K-n names. Three MEDIUM findings were fixed:
  - the `WAYBILL_IN_USE` precondition was missing; it is now K-4.6;
  - two K-numberings existed; §7 of the options document now points to the proposal;
  - the C-2 wording for FAILED_RETRYABLE was unclear; it is now plain.
- Five LOW findings were fixed: the secondary-shipment exception was softened; the 0029 row was corrected; PR-3, PR-4 and PR-5 were added to the notes; the migration notes were completed; the "prevails" scope was explained.
- A second review was not run.

## Amendment accepted (2026-12-21)
- The founder approved the text with "Duyệt K-1…K-8" (relayed by the coordinating session).
- K-1 … K-8 were copied into ADR-016 §3.6 as the amendment of 2026-12-21, with:
  - a *Current effect* block (H-6, §3.3 point 1, T-7, BL and PR-1/5/6, RC-5, N-2, DB-4/DB-6 and 0041);
  - two inline *Current effect* notes, at H-6's sentence and at §3.3 point 1.
- The proposal is marked accepted. D5 and the options document point to ADR-016.
- TEST_STRATEGY §2.6 has LWK-01 … LWK-19 as 📝. Building waits for the acceptance of Phase 11 (Q12).
- Sonnet review of the copy, read-only: "Ready with fixes". K-1 … K-8 match the approved text point by point. Fixed:
  - the naming block is marked as an editorial note taken from the proposal;
  - LWK-14 separates decided guards from build-plan detail;
  - LWK-04 cites §3.3 point 3;
  - LWK-19 added for K-5 (evidence file) and K-8 (gate);
  - Q1–Q12 are pointed to §8a.
- Beyond the approved K text, the copy adds the two inline *Current effect* notes (at H-6 and §3.3 point 1) and the closing *Current effect* block. This follows the ADR's own rule that a partly replaced decision keeps its text and carries a *Current effect* note. They add no obligation.
- No history-appendix entry was added: the amendments of 2026-12-12 and 2026-12-17 added none either, and quote the founder's words inline.
- No code.

## Limits
- Nothing was run. The facts come from reading the code at `c02fe58`.
- The designers' working files are not kept in the repository.
- The reader inventory is grep-based.
