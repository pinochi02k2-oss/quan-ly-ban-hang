# Task Record: a2-2b-hook-fixes (2026-12-09)

## Task ID, agent identity and role
- Task ID: `a2-2b-hook-fixes` (Phase A2, fixes after step A2.3)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `local_7d50c5b5-0f2a-434b-89e0-83b913e532e4` (the same session as A2.3)
- Roles: Orchestrator and Implementer. Reviewers: separate-context AI agents on model Sonnet (see "Reviews").

## Original request (founder's words, quoted)
- "Thiết kế sửa G1–G3" (2026-12-07): design fixes for the A2.3 gaps G1, G2 and G3.
- "Duyệt thiết kế" (2026-12-07): the A2.2b design (rule `shell.stdin`; the hook returns an "ask" decision for git commit, push, fetch, pull, merge, rebase; the two false positives; the Bash rules rewritten from `Bash(x:*)` to `Bash(x *)`; drafts outside the repository, installed by the founder).
- "Merge #55 rồi cài" (2026-12-09): proceed to installation after PR #55.
- "Duyệt cách sửa" (2026-12-09): the follow-up design (A2.2c, recorded here): in a permission mode that shows no prompt, block those git commands instead of asking.

## Task scope
- `.claude/hooks/pre-tool-guard.mjs`, `.claude/hooks/pre-tool-guard.test.mjs`, `.claude/settings.json`: drafted by the agent outside the repository, installed by the founder.
- This Task Record.
- Out of scope: the GitHub ruleset (A2.4); recording OP-2/OP-3 as implemented (A2.5); a full repeat of the A2.3 controls in a new session; the fail-closed test.

## Granted permissions, gates and resource limits
- Level P4 (agent policy files, ADR-021 row 9), gate G-POL; designs approved by the founder (quotes above).
- Local checks: `node --test` on the drafts and on the installed files (no database, no Docker, no network).
- Sync of local `main` and the branch: within "Merge #55 rồi cài" (the installation sequence the agent had proposed: merge, sync `main`, create the branch, install).
- Staging, commit, push and PR: not yet granted for this step. Merge: not granted.
- Budget (OP-6): not set by the founder. Time limit: none set.

## Changed files and resources
- `.claude/hooks/pre-tool-guard.mjs` (changed; installed by the founder)
- `.claude/hooks/pre-tool-guard.test.mjs` (changed; installed by the founder)
- `.claude/settings.json` (changed; installed by the founder): the 34 Bash rules (28 deny, 6 ask) rewritten from `Bash(x:*)` to `Bash(x *)`; rule count unchanged (67 deny, 12 ask); the PowerShell rules and the hook registration unchanged.
- `docs/tasks/2026-12-09-a2-2b-hook-fixes.md` (this file, new)
- Branch `phase-11/a2-2b-hook-fixes` from `main` at `4ff8c2f`.

## What changed in the hook
1. **G1, G2, rule `shell.stdin`:** blocks a shell (`bash`, `sh`, `zsh`, `dash`, `ksh`, `ash`, `fish`, `csh`, `tcsh`, `cmd`, `pwsh`, `powershell`, `wsl`, also through `busybox`) that would read its commands from stdin: after a pipe without its own command (`-c`, `/c`, `-Command <cmd>`) or script; with `-`, `-s` or `/dev/stdin`; `-Command -` or `-File -`; fed by `<` or `<<<`. Blocks code interpreters (`node`, `python`, `perl`, `ruby`, `php`, `deno`, `bun`, `lua`, `Rscript`, `tsx`, `ts-node`, including versioned names such as `python3.12` and `node22`) after a pipe or `<` with no script and no inline-code option. Redirections and trailing comments are not taken as a script; a newline or comment after a pipe keeps the pipe; `env -S` after a pipe is blocked.
2. **G3:** git actions that need the founder's approval for each action (OP-1) are collected: `commit`, `push`, `fetch`, `pull`, `merge`, `rebase`, and, beyond the approved design (stricter, after the first review), `cherry-pick`, `revert`, `am`, `commit-tree`, `ls-remote`, `svn`, `clone`, `fetch-pack`, `send-pack`, `remote update`/`prune`/`add -f`, `submodule add`/`update`/`sync`/`foreach`, `archive --remote`. In permission modes `default`, `acceptEdits` and `plan` the hook returns an "ask" decision (JSON on stdout, exit 0). In any other mode (`auto`, `dontAsk`, `bypassPermissions`, missing or unknown) it blocks them as `git.ask-<command>-unprompted` (A2.2c). A block anywhere in a command wins over an ask.
3. **False positives:** `2>/dev/null`, `2>&1`, `2>nul`, `2>$null` are ignored in read-only checks; `<tool> --version` is read-only for `git`, `node`, `npm`, `npx`, `claude`, `pwsh`, `python`, `python3`. `&` inside a redirection no longer splits a command.
4. **Beyond the approved design (stricter, after the reviews):** `git config` with keys that run another program (`alias.*`, `core.hooksPath`, `core.sshCommand`, `credential.*`, `diff.external`, `filter.*`, `url.*` and others) is blocked, in read and write form; a redirection of a numbered stream to a file (`2>file`) counts as a write.

## Important actions and actual results
- 2026-12-07: research by a separate agent (Claude Code documentation): a hook "ask" decision is documented to prompt even in auto mode; `permission_mode` is a common hook input field with values `default`, `plan`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`; Claude Desktop hosts Claude Code through the Agent SDK `canUseTool` callback. The documentation says nothing about the desktop app approving prompts on its own.
- Drafts written outside the repository (`Read` and `Write` tools; the guard blocks shell copies of policy files, by design). `node --test` on the drafts after each round: 308, then 348, 376 and 377 tests, all passing (exit 0 each time).
- 2026-12-09: PR #55 was already merged (merge commit `4ff8c2f`). `git fetch origin main`, `git switch main`, `git merge --ff-only origin/main` (`5960b71..4ff8c2f`), `git switch -c phase-11/a2-2b-hook-fixes`: exit 0.
- First installation by the founder ("Đã cài xong", 2026-12-09): hashes matched the drafts (hook `a1d738b8…`, tests `cfb9bba6…`, settings `1bd9a633…`); `node --test .claude/hooks/pre-tool-guard.test.mjs 2>&1 | tail -8` (the former false positive) ran: 376 pass, 0 fail.
- Live check, auto mode: `echo "git stash list" | bash` was refused by the hook `[shell.stdin]`. `git fetch no-such-remote-negative-control` ran (exit 128); the founder saw **no prompt** ("Không hiện", 2026-12-09). The hook's "ask" did not reach the founder in auto mode.
- A2.2c designed and approved ("Duyệt cách sửa"). Second installation by the founder ("Đã cài xong", 2026-12-09): hashes match (hook `9ff35ace…`, tests `ef0d4444…`, settings unchanged `1bd9a633…`); `git diff --no-index` before installation showed only the intended three hunks; `node --test`: 377 pass, 0 fail.
- Live check, auto mode: `git fetch no-such-remote-negative-control` was refused: `[git.ask-fetch-unprompted]: … the permission mode "auto" does not show the founder a prompt …`.
- The founder switched the session to Ask permissions ("đã chuyển"); session metadata showed `permissionMode: default`. The same `git fetch` then showed the founder a prompt; the founder approved it ("Có, em đã duyệt", 2026-12-09); the command ran and failed harmlessly (exit 128).

## Actual tests, reviews, CI results and evidence
- Tests: local unit tests only, counts above.
- Reviews (FQ-1), all **AI reviews** by separate-context agents on model Sonnet (a review on model Fable could not run: usage credits), not Human Review:
  1. Not ready: two HIGH (a redirection after a piped shell was read as a script; a newline after a pipe reset the pipe) and MEDIUM items (redirection glued to the command name, `/dev/stdin`, git commands that commit or reach the remote without the six words, `2>` into a policy file), LOW items (more shells). All fixed.
  2. Not ready, regression review: fixes confirmed; about 330 commands compared between the installed and draft hooks with no new bypass; two MEDIUM (a trailing comment read as a script; versioned interpreter names, `env -S`). Fixed; a LOW group (more git commands and config keys) partly fixed (item 4 above). The final fixes of this round were not reviewed again.
  3. Ready, A2.2c change: every git ask form blocks in 13 non-prompting mode values and asks in the three prompting modes; command text cannot influence the mode check; an odd mode value fails closed. The reviewer compared files by eye (the guard refused its diff); the agent then ran the machine diff (above).
- Human Review (XR-2): not required for this step.
- CI: not run.

## Errors, warnings, denied actions and stop reasons
- In auto mode the desktop app approved the "ask" without the founder seeing a prompt (A2.3 for settings ask rules, A2.2b for the hook's ask). The cause is not documented; the observed behaviour is the basis of A2.2c.
- The hypothesis that `Bash(x:*)` rules are not recognized was not confirmed: the PowerShell rules, already in the `x *` form, behaved the same in A2.3. The rewrite only aligns the syntax with the documentation.
- Known limits, unchanged: commands built at run time, script files, `$SHELL`, `tee >(bash)`, `while read` loops, `git bisect run`, `npx tsx -`; read forms of `git config` for the blocked keys are refused (false positive accepted); `cat … >nul` next to a policy file is still refused.
- Not yet verified: prompts in `acceptEdits` and `plan` modes; the A2.3 controls in a new session against this hook; the fail-closed test (deferred by the founder).
- Staging: the guard refuses `git add` of the policy files to the agent (by design, test `git add .claude/settings.json`); the founder stages them or decides another route.

## Proposed follow-ups (for the founder; none done by the agent)
1. Repeat the A2.3 controls in a new session in auto mode and in Ask permissions mode.
2. The fail-closed test (A2.3 Task Record, section 6).
3. A2.4 GitHub ruleset; A2.5 only after 1, 2 and 3.

## Never recorded, never fabricated
- No secret, token, credential, `.env` content or real data is recorded here. What has not happened is stated as such.

## Approver
- The founder: "Thiết kế sửa G1–G3" and "Duyệt thiết kế" (2026-12-07); "Merge #55 rồi cài", "Đã cài xong" (twice), "Không hiện", "Duyệt cách sửa", "đã chuyển" and "Có, em đã duyệt" (2026-12-09).
- Staging, commit, push and PR: not yet approved. Merge: not granted.
