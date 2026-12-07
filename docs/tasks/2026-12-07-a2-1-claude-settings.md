# Task Record: a2-1-claude-settings (2026-12-07)

## Task ID, agent identity and role
- Task ID: `a2-1-claude-settings` (Phase A2, step A2.1)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `cb3ad0c3-7ea7-4a6f-b921-5a193beb2aa9`
- Roles: Orchestrator and Implementer in one session. Reviewer: see "Reviews".

## Original request (founder's words, quoted)
- Phase A2 plan and decisions D-A to D-E: "Duyệt theo đề xuất" (2026-12-07). D-A: the rules live in `.claude/settings.json`, committed to the repository. The plan's risk note: only the founder edits that file directly.

## Task scope
- Create `.claude/settings.json` with Claude Code permission rules: deny reading secrets and local-only files, deny editing the two protected files, deny forbidden Git, database and Docker commands; ask before commit, push and merge.
- Additions beyond the plan's list, all stricter and consistent with ADR-021 (hard limit 2, rows 3, 9, 42) and the plan's risk note: deny editing `.claude/settings.json` itself; ask before rebase and fetch.
- Additions proposed by the first AI review and approved by the founder ("Duyệt bổ sung", 2026-12-07): deny `gh pr merge`, `git commit -am`, `git push -u origin main`, `git add -- .`, `npm run db:provision-role`, `git branch -M`, and editing `CLAUDE.md`, ADR-021, `.claude/settings.local.json` and `.claude/hooks/**`; ask before `git pull`. Final file: 39 deny rules, 6 ask rules.
- Out of scope: hooks (A2.2), negative controls (A2.3), GitHub settings (A2.4), any code, test, CI or migration change.

## Granted permissions, gates and resource limits
- Level P4 (agent policy file, ADR-021 row 9), gate G-POL; plan approved by the founder (G-PLAN).
- W: branch `phase-11/a2-1-claude-settings` from `main` at `c66d5fa`. D (stage, commit, push, open PR) after the founder approves the diff, as in the approved plan. Merge: not granted (row 33).
- CI: standing XR-1 and FQ-7 authorizations (ADR-021 §5.10 point 8).
- Time limit: none set. Budget (OP-6): not set by the founder for this task (the founder may set one or waive it).

## Changed files and resources
- `.claude/settings.json` (new)
- `docs/tasks/2026-12-07-a2-1-claude-settings.md` (this file)

## Important actions and actual results
- `git switch -c phase-11/a2-1-claude-settings c66d5fa`: exit 0.
- `.claude/settings.json` written; `node -e "JSON.parse(...)"` printed "valid JSON", exit 0.
- Staging by explicit path (founder approved the diff with "Duyệt, tiếp tục", 2026-12-07): `git add docs/tasks/2026-12-07-a2-1-claude-settings.md` exit 0; `git add .claude/settings.json` exit 0 and not refused, so the `git add .` deny rule did not over-match this explicit path (a positive control).
- Commit, push and PR: recorded in the PR description after they happen.

## Actual tests, reviews, CI results and evidence
- Tests run locally: none. The rules are not yet proven to load or to refuse anything; that is step A2.3 (negative controls). Until then OP-2 is not called implemented.
- Known limits (the first is stated in Blueprint §C.3): rules on the shell tool match the command string, so the same effect can be reached another way; the PowerShell tool is not covered by these Bash rules; denying `Read(./.env.*)` also hides `.env.example` from the file-read tool (ADR-021 row 1 excludes `.env*` from reading).
- Reviews: FQ-1 requires a separate-context review. **AI review** by a separate-context Reviewer agent (read-only), 2026-12-07. Verdict: FINDINGS. HIGH: GitHub-side merge (`gh pr merge`) and `git pull` match no rule although the plan says ask before merge; the Bash rules do not cover the PowerShell tool (already noted, goes to A2.2). MEDIUM: several command forms are not hard-denied (they fall to ask), the `git add .` prefix may also catch `git add .claude/...`, `db:migrate:status` is over-blocked, gaps for the A2.2 hook (stash, checkout or restore of files, redirection, shell reads of `.env`), and wording here. LOW: mark the additions above; consider denying edits to `CLAUDE.md`, ADR-021, `.claude/settings.local.json` and `.claude/hooks/**`; Blueprint §C.3 says `.claude/` is empty; add a Human Review line. The Task Record wording points are fixed here. The changes to `.claude/settings.json` were put to the founder, because the agent does not change its own permission rules on a reviewer's suggestion; the founder approved them ("Duyệt bổ sung").
- Second **AI review** (separate context, read-only), 2026-12-07, of the file the founder pasted: `.claude/settings.json` passes (all 11 additions present once, the earlier HIGH items fixed, nothing widened); FINDINGS only on this Task Record being out of date (fixed here: scope, review history, the founder's paste, approvals). Note from it: `git add -- .` and `git add .` may also block `git add -- .claude/...` or `git add .claude/...`; staging this file may need the founder.
- Human Review (XR-2): not required for this step; the founder approves the diff.
- CI: not run at the time of writing.

## Errors, warnings, denied actions and stop reasons
- After the founder approved the reviewer-proposed additions ("Duyệt bổ sung", 2026-12-07), the agent tried to add them with the file-edit tool. The tool refused: "File is in a directory that is denied by your permission settings." This shows the new rules were already loaded by the running session and that the deny on editing `.claude/settings.json` works for the edit tool (a first, unplanned negative control; A2.3 still runs the full set). The agent did not work around the refusal.
- The founder pasted the approved content into `.claude/settings.json` by hand (2026-12-07, "Đã dán xong"). The agent then checked it read-only with `node` (exit 0): valid JSON, the deny list (39) and ask list (6) equal the approved lists in order, no BOM, LF line endings, 1698 bytes, SHA-256 `8a8a1e24…b38b52`. No rule has been exercised beyond the one refusal above.

## Never recorded, never fabricated
- No secret, token, credential, `.env` content or real data is recorded here. What has not happened yet is stated as such.

## Approver
- The founder: "Duyệt theo đề xuất" (plan and D-A to D-E), "Duyệt bổ sung" (the additions) and "Đã dán xong" (the pasted file), 2026-12-07.
