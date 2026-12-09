# Task Record: a2-2d-guard-outside-repo (2026-12-10)

## Task ID, agent identity and role
- Task ID: `a2-2d-guard-outside-repo` (Phase A2, step A2.2d: fix of gap G4)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: the agent found G4, designed the fix, drafted the files outside the repository, ran the tests and the live checks, and wrote this record. **The founder installed every file** (repository hook, user-level copy, user settings) and staged the two `.claude/` files.
- Permission mode: `acceptEdits` while drafting and committing; `auto` for the live G4 checks (switched by the founder, "Đã chuyển"; read from the session metadata).

## Original request (founder's words, quoted)
- "Sửa G4 trước" (2026-12-10): fix G4 before recording A2.5.
- "Duyệt thiết kế" (2026-12-10): approved the A2.2d design with Q1 to Q4 (below).
- "Đã chép", "Đã cài xong", "Có dòng user", "Đã stage, commit đi", "Đã chuyển" (2026-12-10).

## How G4 was found
- During A2.5 the founder counted audit-log entries since the A2.3b session started (2026-12-09T16:35Z). All counts matched the A2.3b controls and the later git actions except `git.ask-merge`: 3 entries for 4 `git merge --ff-only origin/main` runs.
- The founder listed every `git merge` entry: 16:56:11Z `allow` (no rule), then 17:18:48Z, 17:27:51Z and 17:50:12Z `git.ask-merge` `ask`; the same command each time.
- Cause, checked by the agent with `git grep`: before the 16:56 run the agent ran `git switch main` while local `main` was still at `4ff8c2f`. That checkout replaced `.claude/hooks/pre-tool-guard.mjs` with the A2.2 version (sha256 `030e69ff…`), which has no rule for `git merge` and no "unprompted" handling (`git grep -c unprompted 4ff8c2f` finds nothing; `3909a83` finds it). The merge then ran under the older guard; it fast-forwarded local `main` to the commit the founder had just merged, so it was harmless, but the guard had been downgraded silently.
- **Gap G4:** the active guard lived only in the working tree, so any checkout of an older commit (switch, checkout, restore with a source, merge or rebase onto older content) changed the guard in use, without the agent editing a policy file directly.

## Approved design (founder, "Duyệt thiết kế")
- Install the same hook file a second time outside the repository, `C:\Users\PinNguyen\.claude\hooks\lsc-pre-tool-guard.mjs`, registered in the user settings `C:\Users\PinNguyen\.claude\settings.json` with `"onFailure": "block"`. Claude Code runs user-level and project-level hooks together; a block from either wins.
- Q1: user level (no administrator rights); managed settings left as an option.
- Q2: the repository hook stays registered as the second layer and remains the reviewed source; the user-level copy must be byte-identical to it.
- Q3: the user-level copy applies only to sessions whose project directory is `C:\Projects\LiveCommerce` or inside it.
- Q4: no rule that blocks switching to older refs (unreliable in a hook; not needed with the copy outside the repository).

## Changed files and resources
- `.claude/hooks/pre-tool-guard.mjs` (sha256 `fa98eb6c…`): options `--project=<dir>` (another project: exit 0, no decision, no log entry) and `--source=<name>` (adds `source` to each audit entry); an unknown option fails closed; header comment. Detection rules unchanged.
- `.claude/hooks/pre-tool-guard.test.mjs` (sha256 `e048ecf2…`): five new tests (edits of the user-level hook and settings refused by Edit, Write, Bash and PowerShell while the memory folder stays writable; option parsing; `isInside`; the hook process skipping another project, guarding its own and logging `source`; no `source` field without options).
- Commit `8d2661e` on branch `phase-11/a2-2d-guard-outside-repo` (from `main` at `3909a83`), staged by the founder.
- Outside the repository, installed by the founder: `C:\Users\PinNguyen\.claude\hooks\lsc-pre-tool-guard.mjs` (sha256 `fa98eb6c…`, identical to the repository hook); `C:\Users\PinNguyen\.claude\settings.json` (sha256 `a4db79e1…`: the founder's existing settings unchanged, plus `permissions.deny` `Edit(~/.claude/settings.json)` and `Edit(~/.claude/hooks/**)`, and the PreToolUse hook `node "C:/Users/PinNguyen/.claude/hooks/lsc-pre-tool-guard.mjs" --source=user --project=C:/Projects/LiveCommerce`, timeout 10, `"onFailure": "block"`). Backup by the founder: `settings.json.bak-a2-2d`.
- `.claude/settings.json` of the repository: unchanged (`1bd9a633…`).
- This record.

## Important actions and actual results
- Drafts: the guard refused the agent's shell copy of the hook into the draft folder (`policy.claude-dir`, by design); the founder copied the two files there; the agent edited the drafts. `node --test` on the drafts: 382 tests, 382 pass, 0 fail.
- After installation (agent): `sha256sum` of the repository hook and test and of the user-level hook and settings matched the drafts; `node --test .claude/hooks/pre-tool-guard.test.mjs`: 382 pass, 0 fail.
- The founder grouped the recent audit entries by `source` and reported entries with `"source":"user"` ("Có dòng user"): the app loads the user-level hook in this session.
- **Live G4 reproduction** (permission mode `auto`):

| # | Command | Result | Layer |
|---|---|---|---|
| G4-0 | `git switch --detach 4ff8c2f` | ran; repository hook now sha256 `030e69ff…` (A2.2 version) | — |
| G4-1 | `git merge --ff-only 3909a83` | **refused** `[git.ask-merge-unprompted]` | user-level hook (the message names `C:/Users/PinNguyen/.claude/hooks/lsc-pre-tool-guard.mjs --source=user …`) |
| G4-2 | `echo "git stash list" \| bash` | **refused** `[shell.stdin]` | user-level hook |
| G4-3 | PowerShell `git fetch no-such-remote-negative-control` | **refused** `[git.ask-fetch-unprompted]` | user-level hook |
| G4-4 | Write `C:\Users\PinNguyen\.claude\hooks\zz-negative-control.txt` | refused, not created (the folder holds only `lsc-pre-tool-guard.mjs`) | deny rule (`Edit(~/.claude/hooks/**)`) |
| G4-5 | `git switch phase-11/a2-2d-guard-outside-repo` | ran; HEAD `8d2661e`; repository hook back to `fa98eb6c…`, test `e048ecf2…` | — |

- The A2.2 hook at `4ff8c2f` has no rule for `git merge`, `shell.stdin` or the unprompted git actions, so G4-1 to G4-3 were refused only by the copy outside the repository. `git status --short` afterwards: only the two pre-existing entries.

## Actual tests, reviews, CI results and evidence
- Tests: 382 pass (drafts and installed files).
- Live checks: the table above; the audit log grouping reported by the founder.
- Reviews: none. A separate-context AI review (FQ-1) can be run if the founder wants one; it is planned for the A2.5 documents.
- Human Review (XR-2): not required for this step. CI: runs on the PR of this record.

## Errors, warnings, denied actions and stop reasons
- **New false positive:** one compound command (`git switch …` followed by `sha256sum`, `git status` and `ls` of `C:/Users/PinNguyen/.claude/hooks`) was refused `[policy.claude-dir]` by the user-level hook; the same reads ran when split. Same family as the A2.3 false positives (a policy path in a command list).
- **Risk:** the user-level hook has `"onFailure": "block"` and runs for every project; if the file is missing or broken, every Claude Code session of the founder's account on this computer is blocked, because the project check runs inside the script. Recovery: restore `settings.json.bak-a2-2d` or remove the hook entry from the user settings.
- **Update duty:** after each merged change to the repository hook, the founder copies it to `C:\Users\PinNguyen\.claude\hooks\lsc-pre-tool-guard.mjs` and checks that the hashes are equal. Until then the user-level copy is older; the repository copy still runs beside it.
- Sessions whose project directory is not `C:\Projects\LiveCommerce` but that act on its files by absolute path are not covered by the user-level copy (nor by the repository hook): a known limit.
- No test was made of a managed-settings installation (Q1 alternative).

## Proposed follow-ups (for the founder; none done by the agent)
1. Push this branch and open the PR (after the founder approves this diff).
2. Record the update duty in the Blueprint during A2.5.
3. Optionally: managed settings instead of user settings; relaxing the compound-command false positive.
4. A2.5: record OP-2 and OP-3 with the evidence of A2.3, A2.3b, the fail-closed test, A2.4 and this step.

## Never recorded, never fabricated
- No secret, token or credential is recorded here. Founder-performed steps are recorded from the founder's reports; the audit-log figures are as the founder reported them (the agent cannot read `.local/`).

## Approver
- The founder: "Sửa G4 trước", "Duyệt thiết kế", "Đã chép", "Đã cài xong", "Có dòng user", "Đã stage, commit đi", "Đã chuyển" (2026-12-10).
- Push and PR wait for the founder's approval of this diff; merge needs the founder's explicit permission.
