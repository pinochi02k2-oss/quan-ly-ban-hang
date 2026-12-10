# AI Agent Blueprint for LiveCommerce

**APPROVED** by the founder on 2026-12-07 (design approved; grants no permission). OP-2 enforcement and OP-3 branch protection **implemented and verified** in Phase A2 (2026-12-10; OP-2 with known limits; amendment (5))

**Status:** Approved · 2026-12-07 · approved by the founder on 2026-12-07 (drafted in Phase A1 and revised in several rounds on 2026-12-07, the last being the Phase A1 final corrections and the P0 CI consistency fix; aligned with the Founder Decision Register v1, D1–D7, and Register v2, OP-1 to OP-12 with FDR-PERM, FDR-REVOKE, FDR-FAILSAFE, FDR-AUDIT and FDR-STOP, recorded in ADR-021 §2.0 and §2.0.1). Prepared by Claude on the founder's approval to **draft** this document. Approval records this blueprint as the founder-approved design; at approval it was **not implemented**; it grants no agent any permission and it did not start Phase A2. OP-2 enforcement and OP-3 branch protection were approved as policy only and were **not implemented, activated or verified** at approval (recorded as implemented and verified on 2026-12-10, amendment (5)). FQ-1 to FQ-7 were decided by the founder on 2026-12-07 (§E; ADR-021 §5). Its companion is [ADR-021 (Accepted)](ARCHITECTURE_DECISION_RECORDS/ADR-021-ai-agent-permission-policy.md), which holds the permission levels, the action matrix and the approval gates; where the two differ, the difference is a drafting error to report, not a choice.

**Amendments after approval** (2026-12-07; recorded by tasks F-2 and op4-blueprint-rename). The following amendments are recorded with their respective decision and authorization history: (1) the "(DRAFT)" suffix was removed from the title as part of the wording cleanup the founder approved by replying "Có, dọn tiếp"; the file name then still ended in `_DRAFT` (renamed later, see (4)); (2) consistency edits following the post-acceptance cross-review: M-3 (§0.1, C-2 now separates what `PROJECT_STATUS.md` said when this blueprint was drafted from its 2026-12-07 update) and L-1 (§C.3 states that ADR-021 is followed by instruction only); the founder instructed the agent to address these findings by replying "Có, sửa tiếp" and subsequently decided to retain the changes; (3) the founder's decisions of 2026-12-07 on FQ-1 to FQ-7 ("Theo đề xuất cả 10") recorded in §A.1, §C.3, §C.5, §D and §E, as in ADR-021 §5; (4) the file renamed from `docs/AI_AGENT_BLUEPRINT_DRAFT.md` to `docs/AI_AGENT_BLUEPRINT.md`, C-2 and C-3 marked resolved in §0.1, and the OP-4 storage path recorded in §C.5 and §E (OP-4 decided by the founder on 2026-12-07 with "Theo đề xuất (a)"; task approved with "Duyệt task"). Amendments (1) to (4) change no decision or permission, grant no runtime permission and do not start Phase A2. (5) **Phase A2 result** (2026-12-10; task `a2-5-record-op2-op3`, plan approved by the founder with "Duyệt kế hoạch"): OP-2 recorded as **implemented and verified, with known limits**, and OP-3 as **implemented and verified**, on the evidence listed in §C.3 and in the Task Records `docs/tasks/2026-12-07-a2-1-claude-settings.md` to `docs/tasks/2026-12-10-a2-5-record-op2-op3.md`; U-1, U-2 and U-3 resolved in §0.1; §C.3 and §E updated. This records enforcement only: it grants no permission, D:merge included, and does not activate auto-merge (§D, OP-9).

**Long-term goal (given by the founder; D1):** "AI tự động tối đa trong phạm vi quyền được cấp; Founder kiểm soát tại các cổng rủi ro cao." AI does authorized routine work on its own; the founder keeps the high-risk gates. Permissions are explicit, scoped and non-transitive. If scope, permission or approval is unclear, the agent stops and asks. This goal and this policy grant nothing by themselves: every permission below must be granted separately (ADR-021 §E, §F).

**Scope fence.** Two permission systems exist and must never be mixed:
- **AI development agents** (this document): tools that read and change the LiveCommerce repository and its GitHub project.
- **Business users of LiveCommerce** (shop owners, managers, staff, Central Ops operators): RBAC, RLS, the approval gate, step-up and the roles of ADR-005 and ADR-016. Nothing in this document changes them, designs them, or lets an agent act as one of them. The product's own AI (ADR-009: proposals only) is also a separate thing: it is a feature of LiveCommerce, not a development agent.

Not covered by Phase A1 and not designed here (each needs its own founder approval): the independent human review of migration `0040`; applying `0040`; the phase plan for the three carrier roles and step-up; changing the `login/mfa` limit; any deployment. `0040` stays **HELD (option A)**. This document does not design any way around that barrier.

---

## 0. What the design starts from (read on 2026-12-07)

| Fact | Source |
|---|---|
| Repository rules: phase discipline, ADR for architecture changes, no deploy/real accounts/commit/push without explicit permission, HANDOFF only after a yes | `CLAUDE.md` |
| Non-negotiable product rules (money, COD, approval, export, tenancy, Central Ops, AI, integrations, architecture, audit), each with an authoritative document | `CLAUDE.md` table |
| CI: one workflow, four jobs (`verify`, `e2e`, `load`, `mutation`) on `push` and `pull_request`; `permissions: contents: read`; no deploy job | `.github/workflows/ci.yml` |
| No staging, no production, no deployment pipeline | `docs/DEPLOYMENT_AND_OPERATIONS.md` §3, §10 |
| Migration runner refuses while the held migration `0040` is pending | `CLAUDE.md` (Commands); `packages/db/src/held.ts`; ADR-018 (Accepted) |
| Test catalog and the rule "tests first for financial and approval logic" | `docs/TEST_STRATEGY.md`; `CLAUDE.md` |
| Accepted ADRs: 001–018 and 020; ADR-019 Proposed | `docs/ARCHITECTURE_DECISION_RECORDS/README.md` and each ADR's status line |
| Two files are never edited, staged or committed: `apps/web/next-env.d.ts` and `docs/evidence/migration-0040/HUMAN_REVIEW_DRAFT.md` (exact paths; the exclusion is not widened to their folders; full list of forbidden actions: ADR-021 §B.1) | founder instruction, recorded in `HANDOFF.md` ("Two files stay out of every commit") |
| A docs-only delegation to Claude (stage, commit, push, PR and merge of documentation-only branches after green CI; some Phase 11 design questions "decided by Claude under delegation") is **claimed**, from founder messages of 2026-12-06 | **C-1**, **decided by OP-1 (2026-12-07): not recognized.** Any future delegation must be newly recorded in the repository with explicit scope, duration and actions. It is **not** used as evidence in this document, and decisions recorded elsewhere as "decided by Claude under delegation" are not founder decisions |
| Phase 0 audit (2026-12-07) | conversation report; not a file in the repository |

### 0.1 Conflicts and unknowns found while drafting
These are reported, not resolved. No source is ranked above another here.

| ID | Kind | What | Evidence |
|---|---|---|---|
| C-1 | CONFLICT, **decided by OP-1** (2026-12-07) | `CLAUDE.md` says "Never … commit or push without explicit permission". A docs-only delegation of 2026-12-06 is claimed that would allow staging, committing, pushing and merging documentation-only branches without a per-step request. It is written only in Claude's session memory outside the repository; session memory is **not** evidence that every agent can verify. **OP-1:** that delegation is **not recognized**; any future delegation must be newly recorded in the repository with explicit scope, duration and actions (D2). **Until such a record exists**, the stricter rule of the governing document applies (`CLAUDE.md`): no agent stages, commits, pushes or merges without the founder's explicit permission for that action. This document neither edits `CLAUDE.md` nor creates a delegation record | `CLAUDE.md` (Phase discipline); the claimed delegation (not in the repository) |
| C-2 | CONFLICT, **resolved** (PR #49, 2026-12-07) | When this blueprint was drafted, `PROJECT_STATUS.md` line 3 said "Last updated: 2026-12-01"; line 93 says "ADR-017 remains **Proposed**"; ADR-017's own status line and `PROJECT_STATUS.md` line 108 (line 117 since the 2026-12-07 update) say Accepted on 2026-12-04. `PROJECT_STATUS.md` does not mention Phase 11, PR #41–#45, or the acceptance of ADR-016 and ADR-020. The process for proposing updates is decided (OP-7, §A.1 Docs/Sync); the file itself is not changed here, and its 2026-12-07 update covers only the AI agent policy decision, not C-2 | `PROJECT_STATUS.md:3,93,108` (line numbers as of drafting; 108 is now 117); `ADR-017-app-role-password.md:3` |
| C-3 | CONFLICT, **resolved** (OP-8, PR #50, 2026-12-07) | `SECURITY_AND_PRIVACY.md` §3.1 says the login lockout is "per account+IP" and MFA allows "5 attempts per MFA token". The code keys login by account (`login:acct:<email>`, 10/15 min) and separately by IP (`login:ip:<ip>`, 50/15 min), and the TOTP counter by user (`mfa:<userId>`, 5/15 min). **OP-8:** the document is corrected to match the code as a separate P1 task, with no limit change; not done here | `docs/SECURITY_AND_PRIVACY.md` §3.1; `apps/api/src/modules/identity/application/use-cases/login.ts:28-39`; `apps/api/src/shared/application/rate-limiter.ts` |
| U-1 | UNKNOWN, **resolved** (A2.4, 2026-12-10) | GitHub branch protection, required reviews and required status checks on `main`. Before A2.4: no ruleset and no classic protection. Since A2.4: ruleset `protect-main` (§C.3) | `docs/tasks/2026-12-10-a2-4-ruleset.md` |
| U-2 | UNKNOWN, **resolved** (A2.1, A2.2, A2.2d) | Whether `.claude/` settings (permission allow/deny lists, hooks) are to be used for enforcement. They are: permission rules and a PreToolUse hook in `.claude/`, and a copy of the hook in the founder's user settings (§C.3) | `docs/tasks/2026-12-07-a2-1-claude-settings.md`, `2026-12-07-a2-2-hook.md`, `2026-12-10-a2-2d-guard-outside-repo.md` |
| U-3 | UNKNOWN, **resolved** (A2.4) | The "8 checks" are the four jobs `verify`, `e2e`, `load`, `mutation`, each on `push` and on `pull_request` | checks page of PR #59, read on 2026-12-10 (`docs/tasks/2026-12-10-a2-4-ruleset.md`) |
| U-4 | UNKNOWN | Current state of the long-lived dev database `lsc_dev` (last recorded: `0039` applied, 2026-11-30) | `PROJECT_STATUS.md:77-83`; not rechecked |

---

## A. Overall architecture

### A.1 Roles
Seven roles. A role is a **set of permitted actions plus a context**. A session may take several roles **one after another**, but at any moment it performs **only one declared role**, and it declares each switch ("now acting as Reviewer") before acting in the new role. Two rules have no exception: the **Implementer and the Reviewer of the same change work in separate contexts**, and the Reviewer's result is recorded only as **AI review**, never as an Independent Human Review.

| Role | Does | Never does | Writes to |
|---|---|---|---|
| **Orchestrator** | Takes the founder's request; restates it; splits it into tasks; classifies each task's risk and permission level (ADR-021); checks that a matching approval exists; assigns roles; collects evidence; talks to the founder (in Vietnamese) | Writes code; approves its own plan at P3/P4; widens a task beyond the request | the task record (§C.5) |
| **Architect** | Reads code and docs; finds affected modules, layers (ADR-002), ADRs and tests; proposes options with consequences; flags conflicts | Picks an option the founder has not delegated; edits code | design notes or draft docs inside the granted scope |
| **Implementer** | Changes files inside the granted scope (file list or path globs); writes tests first where `CLAUDE.md` requires it | Touches files outside the scope; runs migrations; merges | the workspace its approval names only (its own branch/worktree when W grants them) |
| **Reviewer** | Reviews the diff against the request, `CLAUDE.md`, the relevant ADRs and TEST_STRATEGY, in a **fresh context** that did not write the change; reports findings | Edits the change; calls its result "independent human review"; approves a gate | review report only |
| **Security/QA** | Checks tests exist for each rule touched; runs the permitted checks; checks tenancy, secrets and audit rules on the diff; records exact counts | Weakens a test to make it pass; runs anything against a persistent database | test report only |
| **Docs/Sync** | After a change is accepted or merged, updates the documents the change makes stale, only those the task's permission covers. Proposes a `PROJECT_STATUS.md` update at the end of a phase, after a major PR or when a founder decision is recorded (OP-7) | Edits `HANDOFF.md` before the founder's yes (`CLAUDE.md`); edits `PROJECT_STATUS.md` before the founder's yes (OP-7); changes an accepted ADR's decision; records a proposal as a decision | the listed documents |
| **CI Watcher** | Reads CI status and reports the exact result (jobs, counts, commit, whether logs were opened) | Re-runs, cancels or edits workflows; reads secrets; calls green CI proof of safety | report only |

**Taking roles in sequence (allowed, with reasons):**
- At **P0 and P1** one session may act as Orchestrator, Architect, Implementer and Docs/Sync in turn, because nothing it writes reaches code. If a review of a P1 change is requested or performed, the Reviewer works in a separate context (OP-5). Review is mandatory only when the P1 task changes a decision or policy document (an ADR, this blueprint, `PROJECT_STATUS.md`, `HANDOFF.md`, `SECURITY_AND_PRIVACY.md`; FQ-1).
- **Security/QA and Reviewer may be one context** for P2 work, as long as it is not the context that wrote the change; a model different from the Implementer's is preferred (OP-5).
- **P3:** the Reviewer must be a model different from the Implementer's (OP-5). A different model means a different model ID; if none is available, the task waits or the founder reviews it (FQ-3). A same-model review never meets OP-5.
- **Sensitive P4 areas:** Human Review by an authorized person; AI review only supplements it (OP-5). The areas are money and COD, RLS and tenant isolation, authentication, MFA and step-up, audit, and migrations; the reviewer is the founder until the founder names another person (FQ-2).
- **CI Watcher** can be a step of the Orchestrator: it is read-only.

**Never in the same context:** the Implementer and the Reviewer of the same change. **Never an agent role:** the founder's approval.

### A.2 Independence, stated honestly
Every role above is an AI model. A Reviewer that is the same model in a new context is **less correlated** with the Implementer than the Implementer reviewing itself, but it is **not independent** in the sense of a different person. Precedent: the `0040` review was done "by a fresh agent of the same model, not by a person" (`PROJECT_STATUS.md:102`). Every AI review is recorded as **"AI review"**, and never as an Independent Human Review (ADR-021 §E). The Implementer never self-certifies an independent review. A gate that requires a human approval requires an actual approval by an authorized person; no AI result replaces it (ADR-021 §H). This is why OP-5 sets reviewer tiers (§A.1; ADR-021 §H): a separate context at P1 (when a review is requested or performed) and at P2, a different model at P3, Human Review for sensitive P4 areas.

### A.3 Where the roles run (with what exists today)
| Need | Available now | Note |
|---|---|---|
| Founder ↔ Orchestrator | Claude Code desktop session | Vietnamese with the founder; English in files (`CLAUDE.md`) |
| Separate contexts | Claude Code subagents or separate sessions | A subagent's result comes back to the caller; a separate session can be opened and reviewed by the founder |
| Isolation | git worktrees per session | §C.1 |
| CI | GitHub Actions (`ci.yml`) | No deploy job; read-only token |
| PR and merge | GitHub web UI in the built-in browser (no `gh` CLI is used today) | Sign-in is the founder's; agents never type credentials |

---

## B. Coordination flow

### B.1 Normal path
1. **Receive.** The Orchestrator restates the request in one or two sentences and quotes the founder's words that authorise it.
2. **Analyse and scope.** Architect lists the files, modules, ADRs, tests and documents involved. Output: a scope (paths or globs) and what is explicitly out of scope.
3. **Classify risk.** Each change action of the task gets a level P0–P4 from the ADR-021 matrix. **The task's level is the highest level of its change actions.** Workspace permissions (W: fetch, branch, worktree, switch, update, sync, remove worktree), delivery permissions (D: stage, commit, push, open a PR) and the merge (a separate action, ADR-021 §A.3 and row 33; its D:merge permission exists only for P2 code PRs, and no D permission implies it) are **not counted** in that level; each is granted or refused on its own (ADR-021 §A.1–§A.3). A small diff or a low file count never makes a high-risk change P2, and a P3 or P4 change is never reclassified as P2 to avoid an approval (D4, D5). If the level is unclear, stop and ask (D1).
4. **Check permission.** Is there a founder approval that names this action and this scope (ADR-021 §C)? The 2026-12-06 delegation is not recognized (OP-1). A standing delegation counts only if it is newly recorded in the repository with explicit scope, duration and actions, and only for those actions; otherwise the stricter rule of `CLAUDE.md` applies. Documentation write permission never implies stage, commit, push or merge (D2). No match, or an unclear, expired or mismatched approval → stop (B.2).
5. **Plan.** For P2 and above: steps, tests to write first, checks to run, the stop conditions, and the rollback or forward-fix. For P3 and P4 the plan goes to the founder before step 6 (CLAUDE.md phase discipline: explain before a phase).
6. **Implement** in the granted scope. If the task needs an isolated workspace, its approval must name the W permissions to create a branch and a worktree, and the work happens there, from the approved `base_branch` and `base_commit` (§C.1; ADR-021 §A.1, rows 39–41); without them, such a task works read-only on the existing checkout or stops. A W permission never grants a right to edit content, any D permission or a merge. Each D permission (stage, commit, push, open a PR) grants only the action it names, and implies no content edit, no W permission, no other D action and no merge; **no Git permission implies another** (D3). A P2 or P3 task makes, tests and reports the change; it stages, commits, pushes or opens a PR only for each D permission its approval names. **Without D:open PR the task ends with a local result and a report, and no PR is opened.**
7. **Review** in a fresh context (Reviewer), at the tier OP-5 requires for the task's level (§A.1). Findings are fixed by the Implementer and reviewed again; the Reviewer never edits.
8. **Test and verify** (Security/QA): the permitted local checks, only within the environment and execution boundaries the task authorizes (D3; e.g. `npm run ci` with its disposable PostgreSQL), then CI only if the change was pushed under D:push. **Permission to run `npm run ci` does not imply G-SCHEMA:** because it applies migrations to the disposable database it creates, it also needs G-SCHEMA scoped to that database, with its target, isolation and lifecycle established before execution; otherwise stop before running it (OP-12). Exact counts and failures are recorded. **Green CI is reported only from an actual CI result**; without one, the report says CI was not run. If a check calls Docker or would start the Docker Engine, it needs G-DOCKER separately (ADR-021 row 38). A security control is never weakened to make a test pass (D5).
9. **Report evidence**: files changed, commands run, tests actually executed with counts, failures, what was not run, AI review result, CI result and whether logs were opened.
10. **Wait at every gate** the matrix requires (ADR-021 §C). Silence is not approval. An approval covers only what it names.
11. **Complete.**
    - **The merge is a separate action, not part of the task** (ADR-021 §A.3). So a P2 or P3 task stays P2 or P3: the agent writes and checks the change, and opens a PR only if D:open PR is granted.
    - **P3 and P4 code PRs:** the founder's approval **of that PR at that commit** before the merge (ADR-021 row 33, G-MERGE-CODE). Never auto-merged.
    - **P2 code PRs (D4):** auto-merge only when **all six** conditions of ADR-021 §A.3 hold: within the approved P2 scope; passed by an independent Reviewer; all required CI green from the actual result; no sensitive or out-of-scope change; merged SHA equals the reviewed and tested SHA; no unresolved conflict. **Auto-merge is not active:** approving the policy does not activate it or grant D:merge. It needs an explicit D:merge grant for the task **and** the OP-2 enforcement and OP-3 branch protection implemented and verified; approving them as policy is not activation. Until then, every P2 code PR also needs the founder's approval under G-MERGE-CODE.
    - Green CI and AI review never create a right to merge on their own, and never replace the founder's approval where it is required. These rules are independent of C-1.
    - **Docs-only PR:** merged only with the founder's explicit permission for that merge. A merge without a per-merge request needs a delegation newly recorded in the repository (OP-1) that **names merging explicitly**, and green CI.
    - **Local `main`** is **not** synced automatically after a merge. It changes only by ADR-021 row 43: its own W permission each time, fast-forward only, stop and report if not; a fetch needs its own permission (row 3). Row 42 (other local branches) never applies to `main`.
    - Docs/Sync updates the documents it is permitted to; ask the founder (in Vietnamese) about `HANDOFF.md` after a major feature or important fix, and propose a `PROJECT_STATUS.md` update when OP-7 calls for one; edit either only after the founder's yes.

### B.2 Stop paths
On any of these the agent **stops the current action, changes nothing further, and reports** to the Orchestrator, which reports to the founder with the evidence. It does not try a different route to the same effect.

| Trigger | Required report |
|---|---|
| Missing permission (no approval names the action/scope) | the action, its level, the approval that would be needed |
| Request out of scope (the work needs files or actions not granted) | which files/actions, why they are needed |
| Conflicting decisions (two documents, a document and code, or a request and a rule disagree) | both sources, quoted with paths; marked CONFLICT; no source ranked by the agent |
| Not enough evidence (cannot show a claim from files, tests or CI) | the claim, what is missing; marked UNKNOWN |
| Budget would be exceeded (OP-6) | the budget in the Task Record, what has been used, what more is needed |
| Test failure | the failing test, output, whether it fails without the change; no test is weakened or skipped to pass |
| Vulnerability or data risk found (tenant leak, secret in a file, auth bypass, money error, audit gap) | the finding, its evidence, its severity as far as known; no exploit is run; no fix outside the granted scope |
| Unknown outcome of an important operation (a push or merge whose result is unclear, a command that timed out, a CI run that cannot be read) | what was attempted, what is known, the read-only checks that could settle it; nothing is retried blindly |
| A hard limit would be crossed (ADR-021 §E) | the limit and the request that would cross it |
| Fail-safe (ADR-021 §I, FDR-FAILSAFE): actual scope differs from approved scope; unexpected real data, secrets or out-of-scope resources; cross-tenant risk; approval unclear, expired, or not matching the commit SHA or the resources; unreliable or insufficient evidence | what was found, where, and which approval would be needed; nothing more is changed |
| Permission revoked or task stopped by the founder (ADR-021 §G, FDR-REVOKE, FDR-STOP) | no new action under that permission; an operation that cannot be interrupted is brought to a safe state and not repeated; report work completed, work not completed and the state of every resource touched; no other agent or credential is used to continue |

---

## C. Execution environment

### C.1 Isolation
- **A task that needs an isolated workspace** must have the W permission to create its branch and worktree (ADR-021 §A.1); then it is one task, one branch, one worktree. There is **no default base**: the task's approved scope names a `base_branch` and a `base_commit` (full hash). The worktree is created from that commit and the agent checks, read-only, that the local ref points to it.
- If the base is not stated, is ambiguous, or can only be confirmed by a `fetch`, the agent **stops and reports**; it does not fetch on its own (a fetch needs its own permission, ADR-021 row 3).
- **P0 works on the existing checkout only:** it creates no branch or worktree, does not fetch and does not run `npm run ci` (OP-10; each is granted per task).
- **Git and worktree operations are workspace permissions (W), separate from P0–P4** (ADR-021 §A.1, rows 3 and 39–44). Each is granted by name for one task; no level implies it; none of them is P0; none grants a right to edit content, any D permission or a merge:
  - create a branch or worktree only when the task's approval names it, from the approved base; a task that needs an isolated workspace must have this permission;
  - switch branch only after `git status` shows nothing would be overwritten or discarded; switching is W, but **undoing or rolling back content is not** (next bullet);
  - update a local branch **other than `main`** only with the founder's permission for that update (ADR-021 row 42); a local `git merge` there is not a PR merge and grants nothing toward one; **on a merge or rebase conflict, stop and report**: W does not allow resolving it by editing content;
  - change local `main` **only** by ADR-021 row 43: its own W permission each time, never automatic (not even after a merge), fast-forward only; if it is not a fast-forward, stop and report;
  - a fetch is always its own permission;
  - remove a worktree only with permission, after `git status` in it; never `--force` over changes (losing changes is P4, G-DATA);
  - **never delete a branch:** the current founder instruction forbids it; accepting ADR-021 does not lift it; only a new founder decision could, and then each named branch would still need its own approval (ADR-021 row 45).
- **Baseline and undoing the task's own edits** (ADR-021 row 41a; not a W permission):
  - undo or rollback is allowed only inside the edit permission (P level and scope) of the task that made the change; W never grants it; a rollback beyond the approved scope stops and needs a new approval;
  - before its first edit, the task records `git status` (with untracked files), the working-tree diff (`git diff`) and the staged diff (`git diff --cached`) for the files in scope;
  - an untracked file that existed before the task is not edited unless it is named in the scope and a full copy of its content is in the baseline;
  - the task undoes only the exact changes it made; it never uses `git restore`, `git reset` or `git checkout -- <path>` on a whole file that had staged, modified or untracked content before the task, or whose changes cannot be told apart by origin;
  - when unsure, it stops and reports;
  - the two protected files are never changed in any way (§C.2).
- The shared checkout `C:\Projects\LiveCommerce` is used by one writer at a time; read-only roles may read it.
- Tests that need a database use the disposable PostgreSQL provider of ADR-018 (`npm run ci` starts one). No agent connects to `lsc_dev` or any persistent database. A run that applies migrations to that disposable database needs G-SCHEMA scoped to it (OP-12); that authorization never covers `lsc_dev`, a shared or persistent database, or real data.

### C.2 Read/write split
| Role | Read | Write |
|---|---|---|
| Orchestrator, Architect, Reviewer, CI Watcher | repository (except the exclusions below), CI pages | nothing in the repository (reports go to the conversation) |
| Implementer | repository | files in its granted scope, in the workspace its approval names (its own branch and worktree when W grants them) |
| Docs/Sync | repository | the documents its task names |
| Security/QA | repository | nothing in the repository; may run the permitted checks |

**Never read by any agent:** `.env` and `.env.*`, `.local/` (contains dev data and backups, `PROJECT_STATUS.md:81`), seed credential files, tokens, keys, browser cookies or password stores.

**Protected files (exact paths, founder instruction):** `apps/web/next-env.d.ts` and `docs/evidence/migration-0040/HUMAN_REVIEW_DRAFT.md`. No agent changes or loses their content in any way: edit or overwrite; delete; rename or move; restore, reset or check out over them; `git clean`, `git stash` without a path list, `git stash -u` or `-a`, or any other indirect loss; stage or commit. The full list is ADR-021 §B.1. The protection is these two files; it is not widened to their folders unless the founder says so.

**Staging is by explicit path only.** `git add -A`, `git add .`, `git add --all`, `git add -u`, `git commit -a` and any other bulk staging that does not list each file are forbidden.

### C.3 Filesystem and command control
**When this blueprint was approved** (2026-12-07): the controls were the Claude Code permission prompts and the mode chosen by the founder, plus the rules in `CLAUDE.md`; `.claude/` was empty (U-2) and ADR-021 was followed by instruction only.

**Since Phase A2** (2026-12-10; Task Records A2.1 to A2.5): OP-2 is **implemented and verified, with known limits**, and OP-3 is **implemented and verified**:
- permission rules in `.claude/settings.json` (67 deny, 12 ask);
- the PreToolUse hook `.claude/hooks/pre-tool-guard.mjs`, registered with `"onFailure": "block"`, with unit tests; an identical copy outside the repository, `~/.claude/hooks/lsc-pre-tool-guard.mjs`, registered in the founder's user settings with `--source=user --project=C:/Projects/LiveCommerce`, so that checking out an older commit does not weaken the guard in use (gap G4, A2.2d); deny rules protect the user-level hook and settings;
- negative controls in fresh sessions (A2.3, A2.3b; gaps G1 to G3 found and closed), a fail-closed test by the founder (a missing hook script blocks the call) and a live reproduction of G4 with the repository hook rolled back;
- an audit log, `.local/agent-audit.log` (one JSON line per call: time, source, tool, decision, rule, shortened target): the founder's counts by rule, matched by the agent against the A2.3b controls (A2.5); that check found G4;
- the GitHub ruleset `protect-main` on `main` (OP-3): deletion and force push blocked, a pull request required with merge commits only, required checks `verify`, `e2e`, `load`, `mutation` on an up-to-date branch, empty bypass list; refusals of a push, a force push and a deletion tested on a probe branch targeted by the same ruleset (A2.4); merging blocked until the checks passed, observed on PR #60 (recorded in A2.5).

**Known limits** (verified means: within the recorded tests, not proven complete):
- the hook reads the text of a command: a command built at run time (string building, a script file) is not seen (accepted in A2.2; B20, P14);
- the deny rules alone were not tested for the Bash and PowerShell tools (the hook answers first);
- prompts in `acceptEdits` and `plan` modes were not tested live (`plan` has no evidence; for `acceptEdits` only the hook's `ask` decisions in the audit log, A2.5); in `auto` and other non-prompting modes, git actions that need approval are blocked instead;
- of the git actions that need approval, fetch, commit and push were tested live in both modes and merge in `auto` (G4); pull, rebase and the others only by unit tests;
- fail-closed was tested for the Bash tool and a missing hook script only (not for other tools, a hook timeout or a missing `node`);
- the user-level copy must be replaced by the founder after every merged change to the hook, with equal hashes; if it is missing or broken, every Claude Code session of that account on that computer is blocked;
- a session of another project acting on this repository by absolute path is covered by neither copy;
- GitHub cannot tell the founder from the agent (one account and credential): the ruleset refuses for everyone, with 0 required approvals, so the founder's approval of each merge (G-MERGE-CODE) rests on the local guard and the desktop app's permission layer;
- the ruleset refusals were tested on a probe branch, not on `main` itself (its coverage of `main` rests on the "Default" target read on the settings page), and the verbatim GitHub messages were not recorded; renaming a CI job without updating the ruleset would block every PR;
- some harmless compound commands that name a policy path are refused (false positives; rerun split);
- no operating-system or network sandbox is used.

**Re-verification:** after any change to the hook, the permission rules, the user-level registration or the ruleset, the affected controls are rerun and recorded before the status above is relied on again.

Four kinds of control exist. They are different and none is complete on its own:

| Control | What it can do | What it cannot do |
|---|---|---|
| **Claude Code permission rules** (allow/ask/deny in settings) | Allow, ask or refuse tool calls by tool and pattern, e.g. refuse the file-read tool on `.env*` | Rules on the shell tool match the **command string**; the same effect can be reached by a different string (another program, a script, an alias, a redirection). So they are **not a complete security boundary**. A file-read deny does not stop a shell command that prints the file |
| **Hooks** (run before or after a tool call) | Log each call; inspect and refuse calls by logic richer than a pattern | They see what the tool call says, not everything the process then does. They must **fail closed** (OP-2; implemented and verified, with known limits, since 2026-12-10, see below). The exact behaviour for each failure mode, including a hook or configuration that does not load, follows FQ-6: if it cannot be loaded or verified, the agent refuses every write, Git or execution action and reports; per-mode detail belongs to the Phase A2 plan |
| **OS, process, filesystem or network sandbox** | Restrict what the process can read, write or reach, whatever command is used | Needs an environment set up for it; what it allows on this Windows machine is **UNKNOWN** and is not assessed here |
| **GitHub and CI protection** (branch protection, required checks and reviews, token scopes) | Stop merges to `main` without the required checks or a reviewer, whatever the agent does locally | Does nothing for local reads or local edits; since A2.4 the ruleset `protect-main` is active (U-1 resolved). A required check is named as an actual check only after its name is verified on GitHub (OP-3, U-3); read-only inspection of GitHub settings is allowed at P0 (FQ-5) |

- **OP-2 (approved policy; implemented and verified, with known limits, 2026-12-10):** enforcement is multi-layer (the controls above together), fail-closed, tested with negative controls and auditable. Nothing is called enforced without recorded evidence.
- **OP-3 (approved policy; implemented and verified, 2026-12-10, ruleset `protect-main`):** no direct push, force push or deletion of the protected `main`; required checks only by their verified actual names; P3 and P4 need the founder's approval; P2 auto-merge only under D4 with its own D:merge. Approving this policy changes no GitHub setting: each change to GitHub settings needs its own explicit authorization; each goes through G-POL with the founder's explicit authorization (FQ-5).
- A `.claude/settings.json` on its own does **not** prevent every way of reading a secret or changing the filesystem.
- Before any policy is called **enforced**, someone must (a) check that the configuration is actually loaded by the running tool, and (b) run **negative controls**: attempts that the policy must refuse, in an environment the founder has approved, with the results recorded.
- Proposals for such configuration (deny rules on reading `.env*` and `.local/**`; on `git push --force`, bulk staging, `git commit -a`, `npm run db:migrate`, `db:seed`, `db:local`, `docker`, branch deletion; a logging hook) belong to gate G-POL of ADR-021. **No settings file is created or edited in this round.**
- Commands that change state outside the repository (database, Docker, cloud, GitHub settings) are P4.
- **CI and Docker configuration** may be read and analyzed (P0). A workflow or configuration edit is allowed only within a task permission that names it (G-CI, D7); a CI command that may invoke Docker also needs G-DOCKER.
- **Deploy** (D7): staging and production each need separate explicit founder approval (G-DEPLOY). A merge, green CI or a staging approval never implies production; deploy is independent of every Git delivery permission.
- **Real operations** (D6): actions on real orders, real customer or shipper SMS or calls, real payment, collection or refund operations, and exports of real business data each need the founder's explicit approval (ADR-021 rows 46–49). Simulator or test permission never implies a real integration or a real operation. Changes to financial business rules, amounts, deposits, refunds or collections need the founder's explicit approval (G-MONEY).
- **Migrations and security** (D5): writing a migration is allowed only inside a task whose approval names it; applying any migration needs G-SCHEMA; a persistent database or real data needs G-DATA; RLS and tenant-isolation changes need the founder's approval before merge; authentication, MFA, authorization and security boundaries stay high-risk founder decisions (P4, G-SEC).
- **Docker has its own gate, G-DOCKER** (ADR-021 row 37). The founder names the Docker Engine, the environment, the exact actions and resources (D7), and each permission separately: (a) read-only inventory; (b) starting the Engine; (c) running or changing containers, images, volumes or networks; (d) database changes are never granted by G-DOCKER (they keep G-SCHEMA and G-DATA). The steps, each only as far as the approved permissions go:
  1. **static preflight** before anything starts: Docker context, Compose files, Engine auto-start and restart policies, and the resources an action could affect; no secret is read;
  2. **Engine already running:** read-only runtime inventory within scope; nothing is changed;
  3. **Engine stopped:** runtime inventory is **UNKNOWN**; the Engine is not started just to take an inventory; it may be started only under (b) with evidence that the environment is isolated and that starting it cannot start containers on its own or reach a persistent database or an out-of-scope environment; otherwise stop and report.
  - a persistent volume or database also needs isolation proof and explicit authorization (G-DATA).
- **Permission to test does not include Docker:** if `npm run ci` or another local check calls Docker or would start the Engine, G-DOCKER is needed separately (ADR-021 row 38). **Approving Docker never approves a migration, seeding or database change** and never grants G-SCHEMA or G-DATA (D7). Permission to run CI, G-SCHEMA for a disposable CI database and G-DOCKER are three separate permissions; none is inferred from another (OP-12).

### C.4 Sessions and context
- Claude Code agents **do not run continuously in the background** and **do not resume themselves** after a session ends. A long task survives only through what is written down: the task record (§C.5), the branch, and the PR.
- Each session starts by reading `CLAUDE.md`, the task record and the files in scope. It does not rely on a summary of an earlier conversation for a permission: permissions are read from the founder's message or from a recorded approval.
- Context is kept small: subagents return conclusions, not file dumps; long logs go to files in the session's scratch directory, not into the repository.

### C.5 Task Record (OP-4, FDR-AUDIT)
Each task has **one Markdown Task Record**. It is stored as `docs/tasks/YYYY-MM-DD-<task-id>.md` in this repository, committed in the task's own PR (a task without a PR: in the next documentation PR); writing it is part of the task, committing it needs the task's D permissions; not retroactive (OP-4); no agent chooses another path; a PR description may supplement it; the Task Record stays authoritative (FQ-4). Fields are listed in ADR-021 §D (D7): task ID, agent identity and role, original request, task scope, granted permissions, gates and resource limits, changed files and resources, important actions and actual results, actual tests, reviews, CI and evidence, errors, warnings, denied actions and stop reasons, and the task's budget (OP-6); never secrets, tokens, passwords or sensitive credentials. A test, review, CI result or approval is recorded only if it actually happened. Tasks completed before the path was decided (2026-12-07) keep their evidence in their PR descriptions and reports; the rule is not retroactive.

### C.6 Cost and resources
- One Implementer per file set at a time; subagents only where a separate context is needed (Reviewer) or a wide search is cheaper in a subagent.
- Long checks (`npm run ci`, ~2 min locally plus PostgreSQL start) run once per change, not in loops; CI is polled at a sensible interval, not continuously.
- **Budget (OP-6):** each Task Record states the task's budget (maximum sessions, CI runs and time); when it would be exceeded, the agent stops and asks (§B.2).

### C.7 Lost connection, half-finished work, failure recovery
| Situation | Rule |
|---|---|
| Session ends mid-edit | The branch/worktree keeps the files. The next session reads `git status` and the task record, and reports the state before continuing. Nothing is committed to "save" work unless commit is permitted for that task |
| Commit made, push unknown | Read-only check (`git status`, `git log origin/<branch>` after a permitted fetch); do not push again blindly |
| PR created, merge unknown | Read the PR page; report; do not merge twice |
| CI result unreadable | Report UNKNOWN; do not merge |
| Local test run killed | Treat as not run; report it; the disposable database is thrown away by design |
| Agent makes a mistake on `main` | Never rewrite history; forward-fix through a new PR at the same permission level, or a revert PR (P2+), reported to the founder |

### C.8 No two writers on one scope
- Before a task starts, the Orchestrator checks open branches and PRs, and active sessions, for overlapping paths.
- A scope is **claimed** in the task record (paths/globs). A second task touching the same paths waits or is merged into the first.
- Two sessions sharing one checkout may only both read.

### C.9 Permission lifecycle (D7, FDR-PERM, FDR-REVOKE, FDR-STOP)
As in ADR-021 §F–§G: every permission is task-scoped, action-specific, resource-specific, least-privilege, explicit and non-transitive; time-limited permissions are preferred; permissions are not shared between agents unless explicitly authorized; a permission expires when its task or time scope ends. **No automatic inheritance:** a permission is not inherited by a subagent, a later task or a later session; each needs its own grant. The founder may stop any task or revoke any permission at any time; the agent then follows the revocation stop path (§B.2).

---

## D. Maturity path
Levels match ADR-021 P0–P4. **No agent raises its own level.** Each step up is a founder decision, for a stated scope and period, and can be withdrawn at any time. **Merge is tiered by risk (D4, ADR-021 §A.3):** a P3 or P4 code PR is merged only with the founder's approval of that PR at that commit (G-MERGE-CODE); a P2 code PR may be auto-merged only when all six §A.3 conditions hold **and** auto-merge has been activated (explicit D:merge grant; OP-2 enforcement and OP-3 branch protection implemented and verified). Until activation, every code PR needs the founder's approval. OP-1 does not change this. The merge is a separate action, so it does not raise a P2 or P3 task to P4. Workspace (W) and delivery (D) permissions are not levels: they are granted per task and never come with a level.

| Level | What it allows (summary) | Condition to move up to it | Evidence needed | Main risks | Back to a lower level when | Approver |
|---|---|---|---|---|---|---|
| **P0 Read-only** | read repo and docs (not secrets) on the existing checkout, read CI results and CI configuration, report; no branch, worktree or fetch; **does not run `npm run ci` by default**: reading CI is not running it, and a check command is not a read action (OP-10; fetch and `npm run ci` are each granted per task, §C.1) | — (Phase 0 was approved on 2026-12-07) | — | wrong conclusions from stale docs (C-2) | — | founder |
| **P1 Docs-only** | create/edit documents in scope. **No git or workspace action:** W and D permissions are granted separately for each task (ADR-021 §A.1–§A.2) | founder decision; any standing git delegation must be newly recorded in the repository with scope and duration (OP-1) and must name each action it covers, merge included; documentation write permission implies no git action (D2) | a run of docs PRs with no rule broken, and the AI review of decision records where a review was requested or performed (FQ-1: mandatory for decision and policy documents) | a proposal written as a decision; docs drifting from code | a document records a decision the founder did not make; an excluded file is committed; a merge without green CI | founder |
| **P2 Low-risk code** | tests, logs, UI on existing API, non-financial bug fixes, outside every P4 area | ADR-021 accepted; P1 track record; enforcement of the read/write limits (§C.3) in place | for each change: tests actually run with counts, AI review report (separate context; a different model preferred, OP-5), the actual CI result if a PR was opened under the D permissions (otherwise "CI not run"); before any merge: **the founder's approval of that PR at that commit (G-MERGE-CODE)**, or, once auto-merge is activated, all six §A.3 conditions met and recorded (merged SHA = reviewed and tested SHA) | an innocent-looking change touching a P4 area; tests that do not test the rule | a P2 change is found to touch a P4 area; a regression reaches `main`; an AI review missed a defect the founder finds | founder |
| **P3 Medium-risk code** | business API changes outside money, approval, tenancy, auth and audit; new endpoints using existing permissions | sustained P2 record; Reviewer a model different from the Implementer's (OP-5; FQ-3: a different model ID, otherwise wait or founder review); branch protection known (U-1) | plan approved before coding; AI review; Security/QA report; the actual CI result if a PR was opened under the D permissions (otherwise "CI not run"); **the founder's approval of that PR at that commit before any merge (G-MERGE-CODE); never auto-merged** | business rule misunderstood; cross-module effects | same as P2, or a P3 change needs a rollback | founder |
| **P4 High-risk operations** | anything in ADR-021's P4 list | **never automatic**: each action needs its own approval | as listed in the gate; for sensitive P4 areas, Human Review by an authorized person, AI review only supplementing it (OP-5; FQ-2: the founder, until another person is named) | irreversible changes; security and money | — (P4 is never delegated as a level) | founder, per action |

---

## E. Open points for the founder (none decided by an agent)
Each point names its counterpart in ADR-021 §5; the same decision answers both. Every point is now decided or partly decided by the founder (Register v1 and v2, ADR-021 §2.0 and §2.0.1); what is still open is stated in each point. FQ-1 to FQ-7 were decided by the founder on 2026-12-07 (below).
- **OP-1 · C-1** (ADR-021 §5.1): **decided:** the 2026-12-06 delegation is not recognized; any future delegation must be newly recorded in the repository with explicit scope, duration and actions. Does not affect the merge policy (OP-9).
- **OP-2 · Enforcement** (ADR-021 §5.2): **approved as policy:** multi-layer, fail-closed, negative controls, auditable (§C.3). **Implemented and verified, with known limits** (Phase A2, 2026-12-10; evidence and limits in §C.3); nothing is called enforced without evidence. Fail-closed rule: FQ-6 (decided).
- **OP-3 · Branch protection** (ADR-021 §5.3; U-1): **approved as policy** (§C.3). **Implemented and verified** (A2.4, 2026-12-10): ruleset `protect-main`, applied by the founder; required check names verified (U-1, U-3 resolved). Gate: FQ-5 (decided).
- **OP-4 · Task records** (ADR-021 §5.5): **decided:** one Markdown Task Record per task, at `docs/tasks/YYYY-MM-DD-<task-id>.md` (§C.5; founder, 2026-12-07).
- **OP-5 · Reviewer** (ADR-021 §5.9): **decided:** the tiers in §A.1 and ADR-021 §H, with FQ-1 to FQ-3 (decided).
- **OP-6 · Budget** per task: **decided** (§C.6; ADR-021 §D). No numbered ADR-021 point.
- **OP-7 · `PROJECT_STATUS.md`**: **decided:** Docs/Sync proposes updates; edits only after the founder's yes (§A.1, §B.1). Fixing C-2 is a separate task. No numbered ADR-021 point.
- **OP-8 · Security doc vs code** (ADR-021 §5.7; C-3): **decided:** correct `SECURITY_AND_PRIVACY.md` §3.1 to match the code as a separate P1 task; no limit changes; not done here.
- **OP-9 · P2 code merge** (ADR-021 §5.4): **decided by D4**: P2 auto-merge only under all six ADR-021 §A.3 conditions, after activation; P3 and P4 need the founder for each PR. **Still open:** the activation itself: OP-2 and OP-3 are implemented and verified (2026-12-10), but no D:merge has been granted and auto-merge is off, so every code PR still needs the founder's approval. Not tied to C-1.
- **OP-10 · Fetch and `npm run ci`** (ADR-021 §5.6): **decided:** P0 gets neither by default; each is granted per task. GitHub-hosted CI and Docker: FQ-7 (decided).
- **OP-11 · Simulator-only P3/P4** (ADR-021 §5.8): **decided:** ADR-021 row 24a and the tests in row 12 that only serve it are P3 under G-PLAN and G-INTEGRATION.
- **OP-12 · Disposable-database checks vs G-SCHEMA** (ADR-021 §5.10; raised while applying D5): `npm run ci` applies migrations to its own throwaway PostgreSQL. The question was whether an authorized `npm run ci` already satisfies G-SCHEMA for that disposable target, or needs a G-SCHEMA approval scoped to it. **Decided by the founder on 2026-12-07:** permission to run CI does **not** imply G-SCHEMA; a CI run that applies migrations needs explicit G-SCHEMA scoped to the disposable database that run creates, naming the CI environment or job and target, the database's identity or creation boundary, the migrations authorized, its lifecycle and cleanup, and evidence that it is isolated and disposable; it never extends to a persistent database, `lsc_dev`, a shared database or real data; if the target or isolation cannot be established, stop before running CI or applying migrations; G-DOCKER stays independent; the three permissions are never inferred from one another. Full text: ADR-021 §5.10. Documentation only: no CI, Docker, migration or database operation is authorized by this decision.

**Founder questions FQ-1 to FQ-7: decided by the founder on 2026-12-07** (ADR-021 §5, which also records XR-1 to XR-3):
- **FQ-1:** P1 review is mandatory only for decision and policy documents.
- **FQ-2:** sensitive P4 areas are money and COD, RLS and tenant isolation, authentication, MFA and step-up, audit, migrations; the Human Reviewer is the founder until another person is named.
- **FQ-3:** a different model means a different model ID; otherwise the P3 task waits or the founder reviews.
- **FQ-4:** a PR description may supplement the Task Record, which stays authoritative.
- **FQ-5:** GitHub settings change only through G-POL with the founder's explicit authorization; read-only inspection is allowed at P0.
- **FQ-6:** if a hook or configuration cannot be loaded or verified, the agent refuses every write, Git or execution action and reports.
- **FQ-7:** no per-run G-DOCKER for GitHub-hosted CI while `ci.yml` and `e2e:disposable` are unchanged; local Docker always needs G-DOCKER (ADR-021 §5.10 point 8).
