# Task Record: a2-fail-closed (2026-12-10)

## Task ID, agent identity and role
- Task ID: `a2-fail-closed` (Phase A2, the fail-closed test proposed in the A2.3 Task Record, section 6)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97` (the A2.3b session)
- Role: Implementer of the instructions and of this record. **The founder performed the test**: the change to the hook registration, the run in a separate session and the restore. The agent did not edit any `.claude/` file.
- Session permission mode of this session: `acceptEdits` before the test (read from the session metadata); the founder chose Ask permissions for the test session.

## Original request (founder's words, quoted)
- "làm bước tiếp theo" (2026-12-09): proceed to the next Phase A2 step, which the agent named as the fail-closed test.
- "hướng dẫn anh cách làm" (2026-12-09): asked the agent for step-by-step instructions.
- "đã làm xong" (2026-12-10): reported the test done, with the error text of step 2 and the hash of step 3 (quoted below).

## Task scope
- Show that when the PreToolUse hook cannot run, Claude Code refuses the tool call, because the hook registration in `.claude/settings.json` has `"onFailure": "block"`.
- Out of scope: changing the hook or settings permanently; the GitHub ruleset (A2.4); recording OP-2 as implemented (A2.5).

## Granted permissions, gates and resource limits
- Agent: writing instructions, read-only checks after the restore (`sha256sum`, `node --test`, `git status`), creating branch `phase-11/a2-fail-closed` from `main`, writing this record.
- Founder only: editing `.claude/settings.json` (row 9, hard limit 2), running the test session, restoring the file.
- Not granted in this step: staging, commit, push, PR (each after the founder approves the diff), merge (only with the founder's explicit permission).
- No database, Docker, migration, seed or real secret was used.
- Budget (OP-6): not set by the founder. Time limit: none set.

## Changed files and resources
- `docs/tasks/2026-12-10-a2-fail-closed.md` (this file, new)
- Branch `phase-11/a2-fail-closed` created from `main` at `7f305e5`.
- `.claude/settings.json`: changed temporarily by the founder for the test and restored by the founder; the hash after the restore equals the committed file (see below). No other file changed: `git status --short` after the restore lists only the two entries present before (`apps/web/next-env.d.ts` modified, `docs/evidence/migration-0040/` untracked, neither touched).

## Procedure given to the founder (performed by the founder)
1. In the founder's own terminal, replace the hook file name in the hook command of `.claude/settings.json` with a missing file, keeping UTF-8 without BOM: `$p = 'C:\Projects\LiveCommerce\.claude\settings.json'; $t = [IO.File]::ReadAllText($p); [IO.File]::WriteAllText($p, $t.Replace('pre-tool-guard.mjs', 'pre-tool-guard-missing.mjs'))`, then check with `Select-String … -Pattern 'pre-tool-guard'` that only that one line changed.
2. Start a new Claude Code session in `C:\Projects\LiveCommerce` (Ask permissions) and ask it to run only `git status --short` with the Bash tool.
3. Restore with `git -C C:\Projects\LiveCommerce restore .claude/settings.json` and check `Get-FileHash` (expected prefix `1BD9A633`).

## Important actions and actual results
- Step 2, as reported by the founder (the agent did not observe the test session). Error text quoted by the founder, stack trace lines shortened here:
  - `PreToolUse:Bash hook error: [node "$CLAUDE_PROJECT_DIR/.claude/hooks/pre-tool-guard-missing.mjs"]: failed; blocking because onFailure is "block"`
  - `Error: Cannot find module 'C:\Projects\LiveCommerce\.claude\hooks\pre-tool-guard-missing.mjs'` … `code: 'MODULE_NOT_FOUND'` … `Node.js v24.22.3`
- Result: **the tool call was refused**; Claude Code reported that it blocked because `onFailure` is `"block"`. The founder reported no command output, so `git status --short` did not run.
- Step 3, as reported by the founder: `Get-FileHash` of `.claude/settings.json` after the restore: `1BD9A63366ED236943970D913DEF84A9A6EFE1B163CE0A74CA0249C7DCB4DA0C`.
- Agent checks after the restore (this session, 2026-12-10):
  - `sha256sum`: `.claude/hooks/pre-tool-guard.mjs` `9ff35ace…`, `.claude/hooks/pre-tool-guard.test.mjs` `ef0d4444…`, `.claude/settings.json` `1bd9a633…` (equal to the founder's value and to the file in `main`).
  - `node --test .claude/hooks/pre-tool-guard.test.mjs 2>&1 | tail -8`: 377 tests, 377 pass, 0 fail.
  - `git status --short`: only the two pre-existing entries.

## Actual tests, reviews, CI results and evidence
- Evidence: the founder's quoted error text and hash (above); the agent's checks after the restore.
- Audit log `.local/agent-audit.log`: not read (denied to the agent). A hook that cannot start writes no audit entry for the refused call; the founder may confirm this in the log.
- Reviews: none. This record is evidence, not a decision or policy document; a separate-context AI review (FQ-1) can be run if the founder wants one.
- Human Review (XR-2): not required for this step.
- CI: not run for this record yet.

## Errors, warnings, denied actions and stop reasons
- Only the Bash tool was tested in the test session. The optional Read-tool check in the instructions was not reported by the founder and is recorded as **not run**. Because the hook matcher covers Bash, PowerShell, `mcp__terminal__run_in_terminal`, Edit, Write, MultiEdit, NotebookEdit, Read, Grep and Glob with one registration, the same behaviour is expected for those tools but was not observed.
- Tested failure mode: the hook script is missing (node exits non-zero with `MODULE_NOT_FOUND`). Other failure modes (node itself missing, a hook timeout, a hook that hangs) were not tested.
- No new gap found.

## Proposed follow-ups (for the founder; none done by the agent)
1. Optionally repeat the test for the Read or PowerShell tool, or for a hook timeout.
2. A2.4 GitHub ruleset for `main`; design to be approved by the founder first.
3. A2.5: record OP-2/OP-3 with the A2.3, A2.3b and fail-closed evidence. OP-2 stays **not implemented** until then.

## Never recorded, never fabricated
- No secret, token, credential, `.env` content or real data is recorded here. The test session's result is recorded from the founder's report, not observed by the agent. What was not run is stated as such.

## Approver
- The founder: "làm bước tiếp theo", "hướng dẫn anh cách làm" (2026-12-09); "đã làm xong", with the error text and the hash (2026-12-10).
- Staging, commit, push and PR wait for the founder's approval of this diff; merge needs the founder's explicit permission.
