# Task Record: op4-blueprint-rename (2026-12-07)

First Task Record under OP-4 (ADR-021 §D). Not retroactive: earlier tasks of 2026-12-07 keep their evidence in the descriptions of PR #46 to PR #51.

## Task ID, agent identity and role
- Task ID: `op4-blueprint-rename`
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `cb3ad0c3-7ea7-4a6f-b921-5a193beb2aa9`
- Roles: Orchestrator, Implementer and Docs/Sync in one session (P1, Blueprint §A.2). Reviewer: see "Reviews".

## Original request (founder's words, quoted)
- OP-4 decision: "Theo đề xuất (a)" (2026-12-07), choosing the in-repository path `docs/tasks/YYYY-MM-DD-<task-id>.md`.
- Task approval: "Duyệt task" (2026-12-07), approving the proposed combined task: record OP-4, rename the Blueprint, mark C-2 and C-3 resolved, update HANDOFF and PROJECT_STATUS, write this first Task Record, then branch, diff for review, commit, push and PR.

## Task scope
- Rename `docs/AI_AGENT_BLUEPRINT_DRAFT.md` to `docs/AI_AGENT_BLUEPRINT.md` (`git mv`) and update every reference (ADR-021 line 5, `HANDOFF.md`, `PROJECT_STATUS.md`).
- Record the OP-4 storage path in ADR-021 (§D, §5 point 5, OP-4 row, FQ-4 entry, amendment (6)) and the Blueprint (§C.5, §E, amendment (4)).
- Mark C-2 and C-3 resolved in Blueprint §0.1.
- Update the open items in `HANDOFF.md` and `PROJECT_STATUS.md`.
- Out of scope: any code, test, migration, CI workflow or GitHub setting; Phase A2; the two protected files.

## Granted permissions, gates and resource limits
- Level P1 (documentation). Edits to ADR-021 (an Accepted ADR, row 9) only as approved above, recorded as an amendment (row 6).
- W: create branch `phase-11/op4-blueprint-rename` from `main` at `8c5f528` ("Duyệt task").
- D: stage, commit, push, open PR. The proposal the founder approved with "Duyệt task" listed the workflow "Tạo branch … Sửa file, rồi trình diff để anh duyệt trước khi commit. Commit, push, mở PR."; the commit happens only after the founder approves the diff.
- Merge: not granted; needs the founder's explicit permission (row 33).
- CI on push or PR: standing XR-1 and FQ-7 authorizations (ADR-021 §5.10 point 8), `ci.yml` unchanged.
- Time limit: none set; the grants end with this task (ADR-021 §F).
- Budget (OP-6): not set by the founder for this task.

## Changed files and resources
- `docs/AI_AGENT_BLUEPRINT_DRAFT.md` renamed to `docs/AI_AGENT_BLUEPRINT.md`, and edited
- `docs/ARCHITECTURE_DECISION_RECORDS/ADR-021-ai-agent-permission-policy.md`
- `HANDOFF.md`
- `PROJECT_STATUS.md`
- `docs/tasks/2026-12-07-op4-blueprint-rename.md` (this file)

## Important actions and actual results
- `git switch -c phase-11/op4-blueprint-rename 8c5f528`: exit 0; branch created, HEAD at `8c5f528`.
- `git mv docs/AI_AGENT_BLUEPRINT_DRAFT.md docs/AI_AGENT_BLUEPRINT.md`: exit 0; rename staged.
- Text edits applied by a Python script that asserts each replaced text occurs exactly once before replacing it: exit 0 (no assertion failed). A second script applied the reviewer's corrections the same way: exit 0.
- `git add -N docs/tasks/2026-12-07-op4-blueprint-rename.md`: exit 0 (intent to add, so the new file shows in the diff).
- Commit, push and PR: recorded in the PR description after they happen.

## Actual tests, reviews, CI results and evidence
- Tests run locally: none (documentation only; local CI not authorized at P1 by default, OP-10).
- Static checks run locally: a Python check applying the DOC-03 rule (every relative Markdown link resolves) to the five changed files found no broken link; `git grep` found the old file name only in intentional historical mentions; ADR-021 keeps its `**Status:** Accepted` line and its README index entry (DOC-02 rule).
- Reviews: FQ-1 makes a review mandatory for this task (it changes decision and policy documents). **AI review** by a separate-context Reviewer agent (same model, read-only; P1 needs only a separate context), at the founder's request ("Chạy review", 2026-12-07). Verdict: FINDINGS, no blocker: 1 HIGH (the OP-4 register row's third cell still said the path was not decided), 3 MEDIUM (a stale sentence in Blueprint §C.5; the D permissions in this record to be confirmed by the founder; the static checks to be named), 6 LOW (amendment notes incomplete; missing exit codes, time limit and never-recorded line here). Fixed: the HIGH, the stale sentence, the amendment notes, the named checks, exit codes, time limit and never-recorded line. Left as acceptable history: the C-2 body text and C-3 "not done here". The D-permission wording is put to the founder with the diff. This is not a Human Review.
- Human Review (XR-2): not required (no sensitive P4 area).
- CI: not run at the time of writing; the result is reported on the PR.

## Errors, warnings, denied actions and stop reasons
- CI runs #293 (push) and #294 (pull request) on commit `85b0bfa` failed DOC-03: the Static checks line above quoted the link syntax literally, and the test read it as a link to a file named with three dots. The local check had passed because on Windows a path ending in dots resolves to its parent folder. Fixed in the next commit by rewording that line; not merged before the fix.

## Never recorded, never fabricated
- No secret, token, credential, `.env` content or real data is recorded here. Nothing above is recorded unless it happened; what has not happened yet (commit, push, PR, CI) is stated as such.

## Approver
- The founder: "Theo đề xuất (a)" and "Duyệt task", 2026-12-07.
