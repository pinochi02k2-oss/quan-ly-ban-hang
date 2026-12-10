# Task Record: record-0040-decision (2026-12-10)

## Task ID, agent identity and role
- Task ID: `record-0040-decision`
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer (options paper in the conversation, recording, this record). Reviewer: a separate-context AI agent on model Sonnet (FQ-1). Not Human Review.
- Level: P1 (documentation); recording a founder decision in an Accepted ADR under ADR-021 row 7.

## Original request (founder's words, quoted)
- "làm mục 1 trước theo đề xuất" (2026-12-10): prepare the options for migration `0040` before planning Phase 11.
- "Theo đề xuất" (2026-12-10): the founder's decision on the options Q1 to Q3 (below).
- "Cho phép sửa" (2026-12-10): separate permission to edit ADR-018 to record the decision (row 7 (b)).
- "Duyệt diff" (2026-12-10): the recording diff approved; "Có, thêm" (2026-12-10): add this Task Record to the same PR.

## Task scope
- Read-only research: ADR-018, `HANDOFF.md`, `PROJECT_STATUS.md`, `packages/db/src/held.ts`, the header of `packages/db/migrations/0040_function_relation_qualification.sql` (184 lines, SHA-256 `018630dd…`, equal to the pinned value).
- Options Q1 to Q3 presented in the conversation (not as a file).
- Recording the decision in ADR-018, `HANDOFF.md` and `PROJECT_STATUS.md`; this record.
- Out of scope: any code, test, migration, database, CI or `CLAUDE.md` change; the independent human review; applying `0040` anywhere.

## Founder decision recorded
- **Q1 (a):** AI review plus automated evidence suffice for disposable and development databases; an independent human review of `0040` remains required before any database with real data and before any production use (deferred, not waived).
- **Q2 (i):** `0040` to be removed from `HELD_MIGRATIONS`, so that tests and CI run at schema 0040 and runtime shadowing tests can return; applying it to any persistent database still needs the founder's separate approval (G-SCHEMA, G-DATA, with a backup).
- **Q3 (a):** `lsc_dev` stays at schema 0039 for now.
- Unchanged: H1 (HIGH) stays open; the status of ADR-018 is unchanged.

## Granted permissions, gates and resource limits
- Edit of ADR-018 for recording only (row 7: the founder's own decision, separate permission, no content or status change beyond it); edits of `HANDOFF.md` and `PROJECT_STATUS.md`.
- Branch `phase-11/record-0040-decision` from `main` at `f225490`; staging, commit, push and PR after the founder's approval of the diff; merge only with the founder's explicit permission.
- No database, Docker, migration, seed or secret was used. Budget (OP-6) and time limit: not set.

## Changed files and resources
- `docs/ARCHITECTURE_DECISION_RECORDS/ADR-018-held-migrations-and-disposable-databases.md`: a paragraph "Founder decision on `0040` (2026-12-10)" under the Status line; two italic notes added to existing sentences (the Context bullet on `0040` and the difference "No application of `0040` anywhere"); no other existing text changed.
- `HANDOFF.md`: a decision paragraph after the 2026-12-01 decision; Next items 2 and 3.
- `PROJECT_STATUS.md`: Last updated line; Founder actions item 5.
- This record. Commits `b2389e6` (decision record) and the commit that adds this file; PR #64.

## Actual tests, reviews, CI results and evidence
- Tests: none (documentation only). The new lines contain no closing-bracket-then-parenthesis sequence (checked with `grep`).
- **AI review** (separate context, Sonnet, read-only): **Ready**. MEDIUM: running CI or tests at schema 0040 needs a new G-SCHEMA decision, because the standing XR-1 grant in ADR-021 covers the migrations before `0040` only; added to ADR-018 and `HANDOFF.md`. LOW: the phrase "Nothing else in this record changes" was too absolute (replaced by a pointer to the code task, naming D6, D9.5, Consequences and Verification); statements in `HANDOFF.md`, `PROJECT_STATUS.md`, `docs/TEST_STRATEGY.md` and `CLAUDE.md` that will become stale once the code changes are left to the code task (the founder edits `CLAUDE.md`). The fixes were not reviewed again.
- CI: runs on PR #64.

## Errors, warnings, denied actions and stop reasons
- This Task Record was not written with the first commit; the founder agreed to add it to the same PR ("Có, thêm").

## Proposed follow-ups (for the founder; none done by the agent)
1. Plan, then implement after approval: remove `0040` from `held.ts`; update CIH-06/07 and related tests; restore runtime shadowing tests; update `docs/TEST_STRATEGY.md` and the stale lines in ADR-018, `HANDOFF.md`, `PROJECT_STATUS.md`; a new G-SCHEMA decision for disposable databases at schema 0040; text for the founder's edit of `CLAUDE.md`.
2. Later and separately: applying `0040` to `lsc_dev` (Q3), the independent human review (before real data or production), H1.

## Never recorded, never fabricated
- No secret, token, credential or real data is recorded here. `docs/evidence/migration-0040/` was not read.

## Approver
- The founder: "làm mục 1 trước theo đề xuất", "Theo đề xuất", "Cho phép sửa", "Duyệt diff", "Có, thêm" (2026-12-10).
- Merge needs the founder's explicit permission.
