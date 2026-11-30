# Approval of the content of the K6b-2 PRE-RUN, sections 0–9

Record of the Founder's decision, written by the coding agent on the Founder's instruction. Recorded 2026-11-29 22:36 +07. Local, git-ignored. The decision was given in the conversation; it carries no signature or other authentication.

**This approves content. It does not approve execution.**

## 1. What was approved

| Item | Value |
|---|---|
| Decision | **APPROVED**: the content of sections **0–9** |
| File | `PRE-RUN-DRAFT.md` in this directory |
| Exact version, SHA-256 | `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a` (recalculated read-only before this record was written; it matched) |
| Base the draft refers to | `../phase-11-r-main-58a4d8a/PRE-RUN.md`, SHA-256 `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90` (verified) |
| Decision authority | Founder |

The approval is of that version only. A later change of the file is not covered by it.

## 2. The approved points, as the Founder stated them

| Sections | Content |
|---|---|
| 0–1 | K6b-2 is a separate variant; the old K6b stays `NO R RESULT`; the scope inherited from the base PRE-RUN is limited as in the draft |
| 2–4 | D1–D6 are recorded; the data of E and the order of processing are kept within that scope |
| 5–5.1 | The roles of the markers, Q-CONN, Q-XMIN, and the recording of SQL, parameters, connection, times and results are accepted |
| 6 | The classification table is approved, including the precedence of `INVALID RUN`, D3, D5 and D6. In particular, **E absent although T1 returned without error is `NO R RESULT` in every case** |
| 7–9 | The invariants, the limits of the evidence and the separate test file are accepted |

## 3. How to read the labels of the approved version

`PRE-RUN-DRAFT.md` is not edited, so that its hash stays the approved one.

- Its status line ("DRAFT") and the **[PROPOSED]** labels **in sections 0–9** describe the time of writing. This record approves that content.
- **[NOT RUN]** and **[INFERRED]** are unchanged: an approval verifies nothing. They stay until a run shows otherwise.

## 4. Limits of this approval

**Not permitted:**

- writing or editing `k6b2.repro.ts`;
- running `typecheck`, `eslint`, any test, a shake-down or a main run;
- running SQL or any database operation;
- creating a commit, or push;
- accepting K6b-2 evidence, citing it in ADR-016, or treating Phase 11 as complete.

## 5. Not approved: sections 10–12

- Sections 10 (environment and run), 11 (steps of approval) and 12 (open points) are outside this approval.
- **Section 12 needs review**, so that its list of open points does not contradict what D1–D6 and this approval have decided. It is not edited by this record.
