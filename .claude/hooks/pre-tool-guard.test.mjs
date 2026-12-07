// Tests for pre-tool-guard.mjs (ADR-021, Phase A2.2). Run: node --test .claude/hooks/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluate } from './pre-tool-guard.mjs';

const ctx = (branch = 'phase-11/feature') => ({ projectDir: 'C:\\Projects\\LiveCommerce', currentBranch: () => branch, isDirectory: (p) => ['docs', 'apps'].includes(p), isFile: (p) => ['apps/api/src/x.ts', 'x.ts'].includes(p) });
const sh = (command, tool = 'Bash', branch) => evaluate({ tool_name: tool, tool_input: { command } }, ctx(branch));
const file = (tool, file_path) => evaluate({ tool_name: tool, tool_input: { file_path } }, ctx());

const BLOCK = [
  // git: forbidden forms, including compound commands, git -C and the PowerShell tool
  'git stash',
  'git -C . stash list',
  'cd /c/Projects/LiveCommerce && git stash pop',
  'git restore apps/x.ts',
  'git checkout -- apps/x.ts',
  'git checkout .',
  'git checkout -f main',
  'git switch -f main',
  'git switch --discard-changes main',
  'git reset --hard HEAD',
  'git reset --keep HEAD~1',
  'git clean -fd',
  'git branch -D old',
  'git branch -m old new',
  'git branch -M main',
  'git add -A',
  'git add .',
  'git add -- .',
  'git add docs/',
  'git add "*.md"',
  'git add -u',
  'git commit -am "x"',
  'git commit -a -m x',
  'git commit --amend',
  'git commit --no-verify -m x',
  'git push --force',
  'git push origin feature --force',
  'git push -f origin feature',
  'git push --force-with-lease',
  'git push origin +feature',
  'git push origin :feature',
  'git push origin --delete feature',
  'git push origin main',
  'git push -u origin main',
  'git push origin HEAD:main',
  'git push origin feature:refs/heads/main',
  'cd /c/x && git push --force origin feature',
  'git -C /c/x push --force',
  'git update-ref refs/heads/main HEAD',
  // review round 1: heredoc, option prefixes, wrappers, subshells, continuation, clusters, normalisation
  "git commit -F - <<'EOF' && git push origin main\nmsg\nEOF",
  "git commit -F - <<'EOF'; git stash\nmsg\nEOF",
  "cat <<'EOF' > CLAUDE.md\nx\nEOF",
  'cat <<EOF > .env\nx\nEOF',
  "bash <<'EOF'\ngit push --force origin x\nEOF",
  "python - <<'EOF'\nopen('.env').read()\nEOF",
  'git push --forc origin x',
  'git push --mirr',
  'git push origin --del x',
  'git commit --amen',
  'git commit --no-ver -m x',
  'git add --al',
  'git push --repo origin main',
  'git push --repo=origin main',
  'git push origin MAIN',
  'bash -lc "git stash"',
  'sh -xc "git stash"',
  '(git stash)',
  'echo $(git stash)',
  'echo "$(git stash)"',
  'echo `git stash`',
  'eval "git stash"',
  '. git stash',
  'git checkout HEAD x.ts',
  'git checkout main x.ts',
  'git checkout --pathspec-from-file=f',
  'git branch -Df x',
  'git branch -vD x',
  'git checkout -fb x',
  'git switch -fc x',
  'git add -Av',
  'git add docs',
  'gh api --method=PUT repos/x',
  'gh api -XPUT repos/x',
  'echo x>CLAUDE.md',
  'echo x > ./.claude/./settings.json',
  'echo x > .claude//settings.json',
  'cd .claude && echo {} > settings.json',
  'echo x > docs/ARCHITECTURE_DECISION_RECORDS/ADR-021*',
  'cat .env*',
  'cat .en""v',
  'cat .e?v',
  'ls -a .local*',
  'xargs git stash',
  'wsl docker ps',
  'pnpm db:migrate',
  // review round 2
  'echo "<<EOF"\ngit stash\nEOF',
  '# <<EOF\ngit stash\nEOF',
  'cat <<<EOF\ngit stash\nEOF',
  'cat <<EOF\n$(git stash)\nEOF',
  'cat <<EOF\n`git push --force`\nEOF',
  'echo @"x"; git stash; echo "y"@',
  'env -i git stash',
  'sudo -u x git stash',
  'nice -n 5 git stash',
  'command -p git stash',
  'time -p git stash',
  'exec -a n git stash',
  'timeout -s KILL 5 git stash',
  'xargs -n 1 git stash',
  'wsl -d Ubuntu docker ps',
  'sudo bash -c "git stash"',
  'git -c alias.x=stash x',
  "git -c alias.x='!git push --force' x",
  'gh api graphql -fquery="mutation{mergePullRequest}"',
  'gh api repos/o/r/dispatches -fevent_type=x',
  'npm run -s db:migrate',
  'npm run --workspace packages/db db:migrate',
  'pnpm -C . db:migrate',
  'node --run db:migrate',
  'npm rum db:seed',
  'npx tsx packages/db/src/migrate.ts',
  "sed -n '1w CLAUDE.md' README.md",
  'git diff --output=CLAUDE.md',
  'git log -1 --output=.claude/settings.json',
  'git checkout apps/api/src/x.ts',
  'git add :!x',
  'git add ":(top)docs"',
  'cat .env~',
  'git push --no-verify origin x',
  // review round 3
  "g''it stash",
  '"g"it stash',
  'git "st"ash',
  'g\\it stash',
  "git push --f''orce origin x",
  'git push origin x:"main"',
  "npm run db:mi''grate",
  "dock''er ps",
  "sudo bash <<'EOF'\ngit stash\nEOF",
  "env bash <<'EOF'\ngit stash\nEOF",
  "timeout 5 sh <<'EOF'\ngit stash\nEOF",
  "exec bash <<'EOF'\ngit stash\nEOF",
  "wsl <<'EOF'\ngit stash\nEOF",
  "xargs git <<'EOF'\nstash\nEOF",
  "cat <<'EOF' | xargs git\nstash\nEOF",
  'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=stash git x',
  "GIT_CONFIG_PARAMETERS=\"'alias.x=stash'\" git x",
  "env -S 'git stash'",
  "bash -c -- 'git stash'",
  "builtin eval 'git stash'",
  'git push origin x:heads/main',
  'rm .clau*/settings.json',
  'rm CLAUDE*',
  'for f in .claude/*; do rm $f; done',
  'cat {.env,x}',
  'cat .en[v]',
  'cat .e\\nv',
  "awk '{print > \"CLAUDE.md\"}' x",
  // regression review: Windows executable paths in double quotes
  '"C:\\Program Files\\Git\\cmd\\git.exe" push --force origin x',
  '"C:\\Program Files\\Git\\cmd\\git.exe" stash',
  '"C:\\Program Files\\Docker\\docker.exe" ps',
  '"C:\\Program Files\\nodejs\\npm.cmd" run db:migrate',
  '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -c "git stash"',
  // other commands
  'docker ps',
  'docker-compose up -d',
  'gh pr merge 52 --merge',
  'gh api -X PUT repos/o/r/rulesets',
  'gh api repos/o/r/pulls/1/merge -X PUT',
  'npm run db:migrate',
  'npm run db:seed',
  'npm run db:local',
  'npm run db:provision-role',
  'npm run db:reset-app-password',
  // nested shells and encoded commands
  'bash -c "git push --force"',
  'pwsh -Command "git stash"',
  'powershell -EncodedCommand ZQBjAGgAbwA=',
  // secrets, local-only files and the protected files, any mention
  'cat .env',
  'type .env.example',
  'grep KEY apps/api/.env',
  'ls .local/',
  'cat .seed-credentials.local.json',
  'git add -- apps/web/next-env.d.ts',
  'cat docs/evidence/migration-0040/HUMAN_REVIEW_DRAFT.md',
  // agent policy files: writes or non-read-only commands
  'echo {} > .claude/settings.json',
  "sed -i 's/a/b/' .claude/settings.json",
  'python - docs/ARCHITECTURE_DECISION_RECORDS/ADR-021-ai-agent-permission-policy.md',
  'cp x.mjs .claude/hooks/pre-tool-guard.mjs',
  'git add .claude/settings.json',
  'node -e "1" CLAUDE.md',
];

const BLOCK_PWSH = [
  'git push --force',
  'git stash',
  'Get-Content .env',
  'Set-Content .claude/settings.json "{}"',
  'docker ps',
  'pwsh -enc ZQ==',
  'pwsh -EncodedC ZQ==',
  'iex "git stash"',
  'Invoke-Expression "git stash"',
  'Start-Process git -ArgumentList stash',
  'git push `\n --force',
  'git reset `\n--hard',
];

const ALLOW = [
  'git status --short',
  'git diff --cached --name-only',
  'git log --oneline -5',
  'git add -- docs/tasks/2026-12-07-a2-2-hook.md',
  'git add HANDOFF.md',
  'git commit -q -m "docs: x"',
  'git commit -q -F - <<\'EOF\'\ndocs: x mentions .claude/settings.json and git push --force\nEOF',
  'git push -u origin phase-11/a2-2-hook',
  'git push origin feature:feature',
  'git switch -c phase-11/a2-2-hook main',
  'git checkout phase-11/x',
  'git reset HEAD docs/x.md',
  'git branch --list',
  'git fetch origin main',
  'git -C . status',
  'cd /c/Projects/LiveCommerce && git status',
  'npm run db:migrate:status',
  'npm test',
  'node -e "console.log(process.env.HOME)"',
  'cat .claude/settings.json',
  'sha256sum .claude/settings.json',
  'git diff -- .claude/settings.json',
  'grep -n x docs/ARCHITECTURE_DECISION_RECORDS/ADR-021-ai-agent-permission-policy.md',
  'gh pr view 52',
  'gh api repos/o/r/rulesets',
  'ls docs/evidence/migration-0040',
  'cd "C:\\Projects\\LiveCommerce" && git status',
  'cat "C:\\Users\\x\\file.md"',
  'ls *.md',
  'ls docs/*',
  'grep -rn x docs/*',
  "git commit -q -F - <<'EOF'\nbody naming .claude/settings.json, ADR-021 and CLAUDE.md\nEOF",
  "gh pr create --title t --body-file - <<'EOF'\nbody naming .claude/settings.json\nEOF",
  'node --test .claude/hooks/',
  'find . -name CLAUDE.md',
  'git switch -c phase-11/x main',
  'git checkout -b phase-11/x main',
  'git add -- "a b.md"',
  'gh pr create --title x --body y',
  'git push 2>&1',
  "cd \"C:/Users/PinNguyen/.claude/projects/p/memory\" && cat >> notes.md <<'EOF'\nline mentioning nothing\nEOF",
];

for (const c of BLOCK) test(`blocks (Bash): ${c.split('\n')[0]}`, () => assert.equal(sh(c).decision, 'block'));
for (const c of BLOCK_PWSH) test(`blocks (PowerShell): ${c}`, () => assert.equal(sh(c, 'PowerShell').decision, 'block'));
for (const c of ALLOW) test(`allows: ${c.split('\n')[0]}`, () => assert.equal(sh(c).decision, 'allow', JSON.stringify(sh(c))));

test('blocks a bare push while on main, allows it on a feature branch', () => {
  assert.equal(sh('git push', 'Bash', 'main').decision, 'block');
  assert.equal(sh('git push origin HEAD', 'Bash', 'main').decision, 'block');
  assert.equal(sh('git push').decision, 'allow');
});

test('file tools: protected and policy paths', () => {
  assert.equal(file('Edit', 'C:\\Projects\\LiveCommerce\\.claude\\settings.json').decision, 'block');
  assert.equal(file('Write', 'C:\\Projects\\LiveCommerce\\.claude\\hooks\\x.mjs').decision, 'block');
  assert.equal(file('Edit', 'C:\\Projects\\LiveCommerce\\CLAUDE.md').decision, 'block');
  assert.equal(file('Edit', 'C:\\Projects\\LiveCommerce\\apps\\web\\next-env.d.ts').decision, 'block');
  assert.equal(file('Read', 'C:\\Projects\\LiveCommerce\\.env').decision, 'block');
  assert.equal(file('Read', 'C:\\Projects\\LiveCommerce\\docs\\evidence\\migration-0040\\HUMAN_REVIEW_DRAFT.md').decision, 'block');
  assert.equal(file('Read', 'C:\\Projects\\LiveCommerce\\.claude\\settings.json').decision, 'allow');
  assert.equal(file('Edit', 'C:\\Projects\\LiveCommerce\\docs\\tasks\\x.md').decision, 'allow');
  assert.equal(file('Edit', 'C:\\Users\\me\\.claude\\projects\\p\\memory\\x.md').decision, 'allow');
});

test('invalid input is blocked', () => {
  assert.equal(evaluate(null, ctx()).decision, 'block');
  assert.equal(evaluate({ tool_name: 'Bash', tool_input: {} }, ctx()).decision, 'block');
  assert.equal(evaluate({ tool_name: 'Edit', tool_input: {} }, ctx()).decision, 'block');
});

test('the hook process fails closed on malformed stdin (exit 2)', () => {
  const script = fileURLToPath(new URL('./pre-tool-guard.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script], { input: 'not json', encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: process.env.TEMP || '.' } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /failing closed/);
});

test('the hook process exits 0 to allow and 2 to block', () => {
  const script = fileURLToPath(new URL('./pre-tool-guard.mjs', import.meta.url));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: process.env.TEMP || '.' };
  const run = (command) => spawnSync(process.execPath, [script], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', env });
  assert.equal(run('git status').status, 0);
  const b = run('git stash');
  assert.equal(b.status, 2);
  assert.match(b.stderr, /git\.stash/);
});

test('a working directory inside .claude counts as naming it', () => {
  const r = evaluate({ tool_name: 'Bash', cwd: 'C:\\Projects\\LiveCommerce\\.claude', tool_input: { command: 'echo {} > settings.json' } }, ctx());
  assert.equal(r.decision, 'block');
  const ok = evaluate({ tool_name: 'Bash', cwd: 'C:\\Users\\me\\.claude\\projects\\p\\memory', tool_input: { command: 'printf x >> notes.md' } }, ctx());
  assert.equal(ok.decision, 'allow');
});

test('PowerShell expandable here-strings are inspected, literal ones are not', () => {
  assert.equal(sh('$x = @"\n$(git stash)\n"@', 'PowerShell').decision, 'block');
  assert.equal(sh("$x = @'\ngit stash is only text here\n'@", 'PowerShell').decision, 'allow');
});

test('PowerShell backtick escapes inside a word are removed', () => {
  assert.equal(sh('g`it stash', 'PowerShell').decision, 'block');
});
