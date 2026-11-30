# Approval of the content of the K6b-2 PRE-RUN, sections 10–11

Record of the Founder's decision, written by the coding agent on the Founder's instruction. Recorded 2026-11-29 22:40 +07. Local, git-ignored. The decision was given in the conversation; it carries no signature or other authentication.

**This approves content. It does not approve execution.**

## 1. What was approved

| Item | Value |
|---|---|
| Decision | **APPROVED**: the content of sections **10** (including **10.1**) and **11** |
| Founder's words | "Duyệt 10–11", answering "Bạn phê duyệt nội dung mục 10 và 11 (chỉ nội dung, chưa cho làm bước 1) chứ?" |
| File | `PRE-RUN-10-12.md` in this directory |
| Exact version, SHA-256 | `de930eed56a0064d6f0928db02ead78da355c6fc097351d7b1f379dd9bcdf457` (recalculated read-only before this record was written; it matched) |
| Decision authority | Founder |

The approval is of that version only.

## 2. Relation to the earlier approval

| Sections | Where | SHA-256 | Record |
|---|---|---|---|
| 0–9 | `PRE-RUN-DRAFT.md` | `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a` | `APPROVAL.md` (`eff25581163cf05fd4958640f282cc1d3886aef6f6ee5dddf5c19f1338f30a28`), not edited |
| 10–11 | `PRE-RUN-10-12.md` | `de930eed56a0064d6f0928db02ead78da355c6fc097351d7b1f379dd9bcdf457` | this file |

- Sections 10–12 of `PRE-RUN-DRAFT.md` are superseded by `PRE-RUN-10-12.md`. `APPROVAL.md` says sections 10–12 were outside its approval; that remains true of `APPROVAL.md`.
- **K6B2-D7** (a failure of Q-CONN before a marker reading of T2 follows the base rules) is recorded in section 12 of the approved version.
- The status line "PROPOSAL, NOT APPROVED" and the heading "nothing approved to execute" of `PRE-RUN-10-12.md` describe the time of writing; the file is not edited, so that its hash stays the approved one. Execution is still not approved.

## 3. Values not yet filled

The commit, blob and tree hashes of section 10 exist only after step 1. They are to be filled in the final PRE-RUN of step 3, which needs its own approval.

## 4. Limits of this approval

**Not permitted:**

- step 1: writing `k6b2.repro.ts`, `typecheck`, `eslint`, a local commit;
- any shake-down, main run or other test;
- running SQL or any database operation;
- push;
- accepting K6b-2 evidence, citing it in ADR-016, or treating Phase 11 as complete.

Section 12 holds the record of K6B2-D7 and the list of what is not covered; with this approval its one open point, the approval of sections 10 and 11, is closed.
