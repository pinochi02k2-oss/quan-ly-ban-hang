#!/usr/bin/env node
// pre-tool-guard.mjs: Claude Code PreToolUse hook (ADR-021, Phase A2.2; fixes A2.2b, A2.2d).
//
// Blocks tool calls that ADR-021 forbids and that the permission rules in
// .claude/settings.json cannot catch reliably (compound and nested shell
// commands, `git -C`, option prefixes, the PowerShell tool, writes through
// redirection, commands piped into a shell). It is registered with
// "onFailure": "block" and also blocks on any internal error, so it fails
// closed (FQ-6).
//
// Git commands that need the founder's approval for each action (commit,
// push, fetch, pull, merge, rebase and others; OP-1) get an "ask" decision in
// a permission mode that shows prompts (default, acceptEdits, plan). In auto
// mode the desktop app was seen to approve without showing a prompt (A2.3 gap
// G3, A2.2b live check), so in auto, bypassPermissions or an unknown mode
// these commands are blocked.
//
// It is a guard, not a security boundary: it reads the text of a command, so
// a command built at run time (a script file, string building) can still
// evade it (Blueprint §C.3). Exit 0 = allow (the permission rules still
// apply); exit 0 with a JSON "ask" decision on stdout = ask; exit 2 = block.
//
// The same file is also installed outside the repository and registered in the
// founder's user settings (A2.2d, gap G4): checking out an older commit changes
// the copy in .claude/hooks, not that one. Options for that registration:
//   --project=<dir>  apply only when the session's project directory is <dir>
//                    or inside it; otherwise exit 0 without a decision or a log
//                    entry (other projects are not affected);
//   --source=<name>  add "source": <name> to each audit log entry.

import { appendFileSync, mkdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, isAbsolute, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- paths

const SEP_BEFORE = `(^|[\\s"'=:\\\\/(,<>|;&{}])`;
const SEP_AFTER = `(?=$|[\\s"'\\\\/;|&)<>,*?~\\[{}])`;

/** Secrets, local-only files and the two protected files: never read, written or named in a shell command. */
const SECRET_PATTERNS = [
  { id: 'path.env', re: new RegExp(`${SEP_BEFORE}\\.env(\\.[\\w.-]+)?${SEP_AFTER}`) },
  { id: 'path.env-glob', re: new RegExp(`${SEP_BEFORE}\\.[e?*\\[][n?*\\[][v?*\\[]${SEP_AFTER}`) },
  { id: 'path.local', re: new RegExp(`${SEP_BEFORE}\\.local${SEP_AFTER}`) },
  { id: 'path.seed-credentials', re: /\.seed-cred/ },
  { id: 'path.next-env', re: /next-env\.d\.ts/ },
  { id: 'path.human-review-draft', re: /human_review_draft/ },
];

/** Agent policy files: may be read; never edited or written, by any tool. */
const POLICY_PATTERNS = [
  { id: 'policy.claude-dir', re: new RegExp(`${SEP_BEFORE}\\.claude(?=$|[\\s"';|&)<>,*?]|[\\\\/](settings|hooks|$|[\\s"';|&)<>,]))`) },
  { id: 'policy.claude-md', re: new RegExp(`${SEP_BEFORE}claude\\.md${SEP_AFTER}`) },
  { id: 'policy.adr-021', re: /adr-021/ },
];

const firstMatch = (patterns, text) => patterns.find((p) => p.re.test(text));

/** Concrete names a shell glob could expand to; a glob word that matches one is treated as naming it. */
const SECRET_NAMES = ['.env', '.env.local', '.env.example', '.local/x', '.seed-credentials.local.json', 'apps/web/next-env.d.ts',
  'docs/evidence/migration-0040/human_review_draft.md'];
const POLICY_NAMES = ['.claude/settings.json', '.claude/settings.local.json', '.claude/hooks/pre-tool-guard.mjs', 'claude.md',
  'docs/architecture_decision_records/adr-021-ai-agent-permission-policy.md'];

function globToRegExp(glob) {
  // Shell semantics: * and ? do not cross '/', and a leading * ? [ does not match a leading dot.
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    const segStart = i === 0 || glob[i - 1] === '/';
    if (segStart && (c === '*' || c === '?' || c === '[')) re += '(?!\\.)';
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        re += '[' + glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') + ']';
        i = end;
      }
    } else if (c === '{') {
      const end = glob.indexOf('}', i + 1);
      if (end < 0) re += '\\{';
      else {
        re += '(' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|') + ')';
        i = end;
      }
    } else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** True when a word with glob characters (* ? [ {) could expand to one of the names. */
function globNames(words, names) {
  for (const w of words) {
    // Paths are compared from the repository root: drop ./ and any absolute prefix up to the repository folder.
    const t = pathText(w).replace(/^.*\/livecommerce\//, '').replace(/^\.\//, '');
    if (!/[*?[{]/.test(t)) continue;
    let re;
    try {
      re = globToRegExp(t);
    } catch {
      return true; // unreadable glob: treat as naming a protected file (fail closed)
    }
    // A glob that starts with literal text (HUMAN*) may be run from the file's own folder, so test the
    // bare file name too; one that starts with a wildcard (*.md) is tested against full paths only.
    const literalStart = !/^[*?[{]/.test(t.split('/').pop());
    if (names.some((n) => re.test(n) || (literalStart && re.test(n.split('/').pop())))) return true;
  }
  return false;
}

/** Lower-case, forward slashes, no quotes, `/./` and `//` collapsed: the text the path patterns read. */
export function pathText(s) {
  return String(s)
    .toLowerCase()
    .replace(/\\/g, '/')
    .replace(/["'`]/g, '')
    .replace(/\/(\.\/)+/g, '/')
    .replace(/\/{2,}/g, '/');
}

const normalisePath = (p, projectDir) => {
  let s = String(p);
  if (projectDir && isAbsolute(s)) {
    const rel = relative(projectDir, s);
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) s = rel;
  }
  return pathText(s);
};

// ---------------------------------------------------------------- shell parsing

const INTERPRETERS = new Set(['wsl', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'node', 'python', 'python3', 'py', 'perl', 'ruby', 'deno', 'bun', 'php']);
const SHELL_INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'wsl']);
const SAFE_HEREDOC_READERS = new Set(['git', 'gh', 'cat']);

/**
 * Find heredocs (`<<TAG`, `<<-TAG`, `<<'TAG'`) that start outside quotes and comments.
 * - A heredoc that feeds an interpreter: its body is removed here and returned in `fed`, to be inspected.
 * - A heredoc with a quoted tag (a literal body, no substitution) that feeds no interpreter: its body is removed.
 * - Any other heredoc (unquoted tag): its body stays in the text and is inspected as commands.
 * PowerShell only: literal here-strings @'…'@ are removed; expandable @"…"@ stay. A removed here-string
 * piped into a shell is still caught by the stdin rule (shell.stdin).
 */
export function stripHereDocs(cmd, isPowerShell = false) {
  const fed = [];
  let out = '';
  let q = null;
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (q) {
      out += c;
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      out += c;
      i++;
      continue;
    }
    if (c === '#' && (i === 0 || /\s/.test(cmd[i - 1]))) {
      const nl = cmd.indexOf('\n', i);
      out += nl < 0 ? cmd.slice(i) : cmd.slice(i, nl);
      i = nl < 0 ? cmd.length : nl;
      continue;
    }
    const m = c === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<' && cmd[i - 1] !== '<' ? /^<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/.exec(cmd.slice(i)) : null;
    if (!m) {
      out += c;
      i++;
      continue;
    }
    const lineEnd = cmd.indexOf('\n', i);
    if (lineEnd < 0) {
      out += cmd.slice(i);
      break;
    }
    const lineStart = cmd.lastIndexOf('\n', i - 1) + 1;
    const rest = cmd.slice(i + m[0].length, lineEnd);
    const before = cmd.slice(lineStart, i);
    const readerWords = commandWords(before.split(/&&|\|\||;|\|/).pop() || '', isPowerShell);
    const head = exeName(readerWords[0] || '');
    const piped = rest.includes('|');
    // The command that reads the body: look through wrappers (sudo bash <<, env bash <<, xargs git <<).
    const reader = WRAPPERS.has(head) ? exeName(readerWords.find((w, k) => k > 0 && (KNOWN_HEADS.has(exeName(w)) || INTERPRETERS.has(exeName(w)))) || head) : head;
    const pipedInto = rest.split('|').slice(1).map((s) => {
      const pw = commandWords(s, isPowerShell);
      const h = exeName(pw[0] || '');
      return WRAPPERS.has(h) ? exeName(pw.find((w, k) => k > 0 && (KNOWN_HEADS.has(exeName(w)) || INTERPRETERS.has(exeName(w)))) || h) : h;
    });
    const rawHeads = [head, ...rest.split('|').slice(1).map((s) => exeName(commandWords(s, isPowerShell)[0] || ''))];
    const feeds = rawHeads.includes('xargs') ? 'xargs' : [reader, ...pipedInto].find((h) => INTERPRETERS.has(h));
    // A quoted-tag body is skipped only when read directly (no wrapper, no pipe) by git, gh or cat.
    const harmlessReader = !piped && reader === head && SAFE_HEREDOC_READERS.has(head);
    const lines = cmd.slice(lineEnd + 1).split('\n');
    const endIdx = lines.findIndex((l) => l.trim() === m[2]);
    if (endIdx < 0) {
      out += cmd.slice(i);
      break;
    }
    const body = lines.slice(0, endIdx).join('\n');
    const consumed = lines.slice(0, endIdx + 1).join('\n').length;
    out += `<<HEREDOC${rest}\n`;
    if (feeds) fed.push({ interpreter: feeds, body });
    else if (!(m[1] && harmlessReader)) out += body + '\n';
    i = lineEnd + 1 + consumed;
  }
  if (isPowerShell) out = out.replace(/@'[\s\S]*?'@/g, "''");
  return { cmd: out, fed };
}

/**
 * Split into segments on && || ; | & ( ) { } and newlines, outside quotes. Each segment says whether it
 * reads the output of a pipe: a single `|` before it (`|&` and PowerShell's `| &` count; `||` does not).
 */
export function pipeSegments(cmd) {
  const out = [];
  let cur = '';
  let q = null;
  let pending = false;
  const push = () => {
    if (cur.trim()) {
      out.push({ seg: cur.trim(), piped: pending });
      pending = false;
    }
    cur = '';
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      cur += c;
      continue;
    }
    if (c === '|') {
      push();
      if (cmd[i + 1] === '|') {
        pending = false;
        i++;
      } else pending = true;
      continue;
    }
    if (c === '&' && cmd[i + 1] === '&') {
      push();
      pending = false;
      i++;
      continue;
    }
    // A comment runs to the end of the line (Bash and PowerShell).
    if (c === '#' && !cur.trim()) {
      const nl = cmd.indexOf('\n', i);
      i = nl < 0 ? cmd.length : nl - 1;
      continue;
    }
    // A newline right after a pipe continues the pipe (`a |` then `bash` on the next line).
    if (c === '\n') {
      if (cur.trim()) push();
      cur = '';
      continue;
    }
    if (c === ';') {
      push();
      pending = false;
      continue;
    }
    // `&` inside a redirection (2>&1, <&3, &>file) is not a separator.
    if (c === '&' && (cmd[i - 1] === '>' || cmd[i - 1] === '<' || cmd[i + 1] === '>')) {
      cur += c;
      continue;
    }
    if (c === '&' || c === '(' || c === ')' || c === '{' || c === '}') {
      push();
      continue;
    }
    cur += c;
  }
  push();
  return out;
}

/** Split into segments on && || ; | & ( ) and newlines, outside quotes. */
export function splitSegments(cmd) {
  return pipeSegments(cmd).map((s) => s.seg);
}

/** Commands inside $( ), backticks (Bash only) and quoted strings that a shell would run. */
function substitutions(cmd, isPowerShell) {
  const found = [];
  const re = /\$\(([^()]*)\)/g;
  let m;
  while ((m = re.exec(cmd))) found.push(m[1]);
  if (!isPowerShell) {
    const bt = /`([^`]*)`/g;
    while ((m = bt.exec(cmd))) found.push(m[1]);
  }
  return found;
}

/**
 * Split a segment into words the way a shell builds them: adjacent quoted and unquoted
 * pieces join into one word (g''it → git), and escapes are removed (backslash in Bash,
 * backtick in PowerShell).
 */
export function tokenize(seg, isPowerShell = false) {
  const esc = isPowerShell ? '`' : '\\';
  const toks = [];
  let cur = '';
  let inWord = false;
  let q = null;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (q) {
      if (c === q) q = null;
      // Inside double quotes Bash drops a backslash only before $ ` " \ and newline; PowerShell's backtick escapes anything.
      else if (q === '"' && c === esc && i + 1 < seg.length && (isPowerShell || '$`"\\\n'.includes(seg[i + 1]))) cur += seg[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      inWord = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (inWord) toks.push(cur);
      cur = '';
      inWord = false;
      continue;
    }
    if (c === esc && i + 1 < seg.length) {
      cur += seg[++i];
      inWord = true;
      continue;
    }
    cur += c;
    inWord = true;
  }
  if (inWord) toks.push(cur);
  return toks;
}

const PREFIX_WORDS = new Set(['do', 'then', 'else', 'elif', '$', '!']);
/** Commands that run another command after their own options (which may take values). */
const WRAPPERS = new Set(['builtin', 'sudo', 'doas', 'time', 'command', 'exec', 'nohup', 'env', 'nice', 'ionice', 'stdbuf', 'setsid', 'timeout', 'xargs', 'wsl', 'watch', 'chrt', 'taskset', 'runas', 'parallel', 'busybox']);
/** Command names the guard has rules for; a wrapper is unwrapped at the first of these. */
const KNOWN_HEADS = new Set(['git', 'gh', 'docker', 'docker-compose', 'podman', 'nerdctl', 'npm', 'pnpm', 'yarn', 'bun', 'node', 'npx', 'tsx', 'ts-node',
  'bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'eval', 'iex', 'invoke-expression', 'source', 'start-process', 'saps', 'invoke-command', 'icm',
  'python', 'python3', 'py', 'perl', 'ruby', 'deno', 'php']);
export const exeName = (t) => String(t).replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

/** Drop prefixes (env assignments, sudo, `do`) and return the command words. */
export function commandWords(seg, isPowerShell = false) {
  const toks = tokenize(seg, isPowerShell);
  let i = 0;
  while (i < toks.length && (PREFIX_WORDS.has(toks[i].toLowerCase()) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) i++;
  return toks.slice(i);
}

/** A long option written in full or as a unique prefix of at least 4 characters (git accepts prefixes). */
const isLong = (arg, full) => {
  const name = String(arg).split('=')[0];
  return name.startsWith('--') && name.length >= 4 && full.startsWith(name);
};
const hasLong = (args, list) => args.some((a) => list.some((f) => isLong(a, f)));
const hasExact = (args, list) => args.some((a) => list.includes(a));
const shortCluster = (args, letters) => args.some((a) => /^-[a-zA-Z]+$/.test(a) && [...letters].some((l) => a.includes(l)));

// ---------------------------------------------------------------- wrappers

/** If a segment runs another command (`bash -c`, `pwsh -Command`, `xargs`, `wsl`), return what it runs. */
function unwrap(words) {
  const head = exeName(words[0] || '');
  if (['eval', 'iex', 'invoke-expression', 'source', '.', 'start-process', 'saps', 'invoke-command', 'icm'].includes(head))
    return { block: { id: 'shell.eval', reason: `${head} runs a command that cannot be inspected` } };
  if (head === 'env') {
    const s = words.findIndex((w, k) => k > 0 && (w === '-S' || w.startsWith('--split-string') || /^-S./.test(w)));
    if (s > 0) {
      const w = words[s];
      const first = w === '-S' ? '' : w.startsWith('--split-string=') ? w.slice('--split-string='.length) : w.startsWith('-S') ? w.slice(2) : '';
      return { cmd: [first, ...words.slice(w === '-S' || w === '--split-string' ? s + 1 : s + 1)].join(' ') };
    }
  }
  if (WRAPPERS.has(head)) {
    const j = words.findIndex((w, k) => k > 0 && KNOWN_HEADS.has(exeName(w)));
    if (head === 'xargs' && j > 0) return { block: { id: 'shell.xargs', reason: 'xargs builds arguments from input that cannot be inspected' } };
    return { words: j > 0 ? words.slice(j) : [] };
  }
  if (!SHELL_INTERPRETERS.has(head)) return null;
  for (let j = 1; j < words.length; j++) {
    const w = words[j].toLowerCase();
    if (head === 'pwsh' || head === 'powershell') {
      if (w.length >= 2 && '-encodedcommand'.startsWith(w) && w.startsWith('-e')) return { block: { id: 'shell.encoded', reason: 'encoded commands cannot be inspected' } };
      if (w.length >= 2 && '-command'.startsWith(w) && w.startsWith('-c')) return { cmd: words.slice(j + 1).join(' ') };
    } else if (head === 'cmd') {
      if (w === '/c' || w === '/k') return { cmd: words.slice(j + 1).join(' ') };
    } else if (/^-[a-z]*c[a-z]*$/.test(w)) {
      const rest = words.slice(j + 1);
      if (rest[0] === '--') rest.shift();
      return { cmd: rest.join(' ') };
    }
  }
  return null;
}

// ---------------------------------------------------------------- commands read from stdin (A2.3 gaps G1, G2)

const CODE_INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'perl', 'ruby', 'deno', 'bun', 'php', 'lua', 'rscript', 'tsx', 'ts-node']);
/** Interpreter name without a version or alias: python3.12 → python3, python2 → python, node22/nodejs → node, mksh → sh. */
const interpreterName = (w) => {
  const h = exeName(w);
  if (/^python3[\d.]*$/.test(h)) return 'python3';
  if (/^(python|pypy)[\d.]*$/.test(h) || /^pypy3[\d.]*$/.test(h)) return 'python';
  if (/^node(js)?[\d.]*$/.test(h)) return 'node';
  if (/^(php|perl|ruby|lua|bash|zsh|ksh)[\d.]*$/.test(h)) return h.replace(/[\d.]+$/, '');
  if (['mksh', 'pdksh', 'oksh', 'yash', 'posh'].includes(h)) return 'sh';
  return h;
};
/** Options that give the interpreter its code inline (the code is in the command, stdin is data). */
const INLINE_CODE = {
  node: ['-e', '--eval', '-p', '--print', '--test', '--run'],
  python: ['-c', '-m'],
  python3: ['-c', '-m'],
  py: ['-c', '-m'],
  perl: ['-e', '-E'],
  ruby: ['-e'],
  php: ['-r'],
  deno: [],
  bun: ['-e', '--eval', '-p', '--print'],
  lua: ['-e'],
  rscript: ['-e'],
  tsx: ['-e', '--eval', '-p', '--print', '--test'],
  'ts-node': ['-e', '--eval', '-p', '--print'],
};
/** Interpreter options that take a separate value (that value is not a script). */
const VALUE_OPTS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '-W', '-X']);
const SHELL_VALUE_OPTS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file', '-d', '--distribution', '-u', '--user', '--cd', '--shell-type']);
const REDIRECT_IN = /^\d*<(?!<)|^<<</;
/** Any redirection word: <f, 2>f, >>f, &>f, >&2, <<<x (with or without its target attached). */
const REDIRECT_ANY = /^(\d*[<>]|&>)/;
/** A redirection operator whose target is the next word. */
const REDIRECT_OP_ALONE = /^(\d*(<|<<<|>|>>|>&|<&)|&>|&>>)$/;
/** Operands that are stdin itself. */
const STDIN_PATH = /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/i;
const STDIN_BLOCK = { id: 'shell.stdin', reason: 'a command fed to a shell or interpreter through a pipe or stdin cannot be inspected' };

/** The operands of a command: its words without redirections and their targets. */
function withoutRedirects(args) {
  const out = [];
  for (let j = 0; j < args.length; j++) {
    if (REDIRECT_OP_ALONE.test(args[j])) {
      j++;
      continue;
    }
    if (REDIRECT_ANY.test(args[j])) continue;
    out.push(args[j]);
  }
  return out;
}

/**
 * A shell or interpreter that would read its commands from stdin: after a pipe, from `<` or `<<<`,
 * or told to with `-`, `-s`, `/dev/stdin`, `-Command -` or `-File -`. Heredocs are handled by stripHereDocs.
 */
function stdinRule(rawWords, piped) {
  // A trailing comment is not an operand (`| bash # c`).
  const hash = rawWords.findIndex((w, k) => k > 0 && w.startsWith('#'));
  let words = hash > 0 ? rawWords.slice(0, hash) : rawWords;
  // A redirection written against the command name (sh<f, node<<<x) belongs to the command.
  const glued = /^([^<>]+)(<.*)$/.exec(words[0] || '');
  if (glued) words = [glued[1], glued[2], ...words.slice(1)];
  const head = interpreterName(words[0] || '');
  // env -S splits a string into a command: after a pipe it may be a shell reading stdin.
  if (head === 'env' && piped && words.some((w, k) => k > 0 && (w === '-S' || w.startsWith('--split-string') || /^-S./.test(w)))) return STDIN_BLOCK;
  const redirect = words.slice(1).some((a) => REDIRECT_IN.test(a));
  const args = withoutRedirects(words.slice(1));
  const lower = args.map((a) => a.toLowerCase());
  if (head === 'pwsh' || head === 'powershell') {
    for (let j = 0; j < lower.length; j++) {
      const w = lower[j];
      const isCommand = w.length >= 2 && '-command'.startsWith(w) && w.startsWith('-c');
      const isFile = w.length >= 2 && '-file'.startsWith(w) && w.startsWith('-f');
      if (isCommand || isFile) return lower[j + 1] === undefined || STDIN_PATH.test(lower[j + 1]) ? STDIN_BLOCK : null;
    }
    return piped || redirect ? STDIN_BLOCK : null;
  }
  if (head === 'cmd') {
    if (lower.some((w) => w === '/c' || w === '/k')) return null;
    return piped || redirect ? STDIN_BLOCK : null;
  }
  if (SHELL_INTERPRETERS.has(head)) {
    // bash sh zsh dash ksh wsl
    if (head !== 'wsl' && lower.some((w) => /^-[a-z]*c[a-z]*$/.test(w))) return null;
    if (lower.includes('-s') || lower.some((w) => STDIN_PATH.test(w))) return STDIN_BLOCK;
    if (redirect) return STDIN_BLOCK;
    if (!piped) return null;
    for (let j = 0; j < args.length; j++) {
      if (SHELL_VALUE_OPTS.has(args[j])) {
        j++;
        continue;
      }
      if (args[j] === '--') return args[j + 1] ? null : STDIN_BLOCK;
      if (!args[j].startsWith('-') && !args[j].startsWith('+')) return null; // a script or command operand: stdin is data
    }
    return STDIN_BLOCK;
  }
  if (CODE_INTERPRETERS.has(head) && (piped || redirect)) {
    if (lower.some((w) => STDIN_PATH.test(w))) return STDIN_BLOCK;
    const inline = INLINE_CODE[head] || [];
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (inline.includes(lower[j].split('=')[0])) return null;
      if (VALUE_OPTS.has(a)) {
        j++;
        continue;
      }
      if (!a.startsWith('-')) return null; // a script: stdin is data for it
    }
    return STDIN_BLOCK;
  }
  return null;
}

// ---------------------------------------------------------------- git rules

const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

/**
 * Git actions that need the founder's approval for each action (OP-1): the hook asks (A2.3 gap G3).
 * Beyond the six ask rules: commands that also create commits or reach the remote (A2.2b review).
 */
const ASK_GIT = new Set(['commit', 'push', 'fetch', 'pull', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'commit-tree', 'ls-remote', 'svn',
  'clone', 'fetch-pack', 'send-pack']);
const askGit = (sub, args) => {
  const a0 = (args[0] || '').toLowerCase();
  return ASK_GIT.has(sub) ||
    (sub === 'remote' && (['update', 'prune'].includes(a0) || (a0 === 'add' && args.some((x) => x === '-f' || x === '--fetch')))) ||
    (sub === 'submodule' && ['add', 'update', 'sync', 'foreach'].includes(a0)) ||
    (sub === 'archive' && args.some((x) => x.startsWith('--remote')));
};
/** git config keys that make git run another program (blocked in any form, read or write). */
const GIT_CONFIG_EXEC = /^(alias\.|core\.(hookspath|sshcommand|pager|editor|fsmonitor|askpass|gitproxy)|include\.|includeif\.|credential\.|diff\.external|diff\.[^.]+\.(textconv|command)|filter\.|merge\.[^.]+\.driver|gpg\.|sequence\.editor|url\.|uploadpack\.|receivepack\.)/i;

function parseGit(words) {
  let i = 1;
  let dir = null;
  while (i < words.length && words[i].startsWith('-')) {
    const w = words[i];
    if (GIT_GLOBAL_WITH_VALUE.has(w)) {
      if (w === '-C') dir = words[i + 1];
      i += 2;
    } else i += 1;
  }
  return { sub: (words[i] || '').toLowerCase(), args: words.slice(i + 1), dir };
}

function positionals(args, withValue = []) {
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') return { pos, rest: args.slice(i + 1), dashdash: true };
    if (withValue.includes(a)) i++;
    else if (!a.startsWith('-')) pos.push(a);
  }
  return { pos, rest: [], dashdash: false };
}

function gitRule(words, ctx) {
  const { sub, args, dir } = parseGit(words);
  const block = (id, reason) => ({ id: `git.${id}`, reason });
  for (let i = 1; i < words.length && words[i] !== sub; i++) {
    if ((words[i] === '-c' && /^(alias\.|core\.hookspath|core\.sshcommand|core\.pager|core\.editor)/i.test(words[i + 1] || '')) || words[i].startsWith('--config-env'))
      return block('config-alias', 'git -c alias/hook settings can run another command (hard limit 4)');
  }
  switch (sub) {
    case 'stash':
      return block('stash', 'git stash can hide or lose uncommitted changes (ADR-021 row 41a, hard limit 15)');
    case 'restore':
      return block('restore', 'git restore can discard file content (row 41a, hard limit 15)');
    case 'checkout': {
      if (hasExact(args, ['.', '-p', '-B', '--ours', '--theirs']) || hasLong(args, ['--force', '--patch', '--pathspec-from-file', '--ours', '--theirs']) || shortCluster(args, 'fpB'))
        return block('checkout-files', 'forced checkout or checkout of files can discard content (row 41a)');
      const { pos, dashdash } = positionals(args, ['-b', '--orphan', '--track', '-t']);
      if (dashdash || pos.length > 1 || (pos.length === 1 && ctx.isFile(pos[0], dir)))
        return block('checkout-files', 'checkout of files can discard content (row 41a)');
      return null;
    }
    case 'switch':
      if (hasExact(args, ['-C']) || hasLong(args, ['--force', '--discard-changes', '--force-create']) || shortCluster(args, 'fC'))
        return block('switch-force', 'forced switch can discard changes (row 41)');
      return null;
    case 'reset':
      if (hasLong(args, ['--hard', '--keep', '--merge'])) return block('reset', 'reset --hard/--keep/--merge (hard limit 15)');
      return null;
    case 'clean':
      return block('clean', 'git clean deletes untracked files (row 41a)');
    case 'branch':
      if (hasLong(args, ['--delete', '--move', '--copy', '--force']) || shortCluster(args, 'dDmMcCf'))
        return block('branch-delete-move', 'deleting, renaming, copying or forcing a branch is forbidden (row 45)');
      return null;
    case 'add': {
      if (hasExact(args, ['.', './', ':/', '*']) || hasLong(args, ['--all', '--update', '--patch', '--interactive', '--pathspec-from-file', '--no-ignore-removal']) || shortCluster(args, 'Aupi'))
        return block('add-bulk', 'stage by explicit file path only (row 29)');
      const { pos, rest } = positionals(args);
      for (const p of [...pos, ...rest]) {
        if (p.startsWith(':') || p.endsWith('/') || p.endsWith('\\') || /[*?[]/.test(p) || p === '.' || ctx.isDirectory(p, dir))
          return block('add-bulk', 'stage by explicit file path only (row 29)');
      }
      return null;
    }
    case 'commit':
      if (hasLong(args, ['--all', '--amend', '--no-verify', '--include', '--only']) || shortCluster(args, 'ani'))
        return block('commit', 'commit -a, --amend and --no-verify are forbidden (rows 29, 30)');
      return null;
    case 'push':
      return pushRule(args, dir, ctx);
    case 'config':
      // Setting an alias or a command-running key makes a later `git <alias>` run something else (A2.2b review).
      if (args.some((a) => GIT_CONFIG_EXEC.test(a)))
        return block('config-alias', 'git config of aliases or command-running keys can run another command (hard limit 4)');
      return null;
    case 'update-ref':
    case 'filter-branch':
    case 'filter-repo':
    case 'replace':
    case 'reflog':
      return block(sub, `git ${sub} can rewrite refs or history (hard limit 15)`);
    default:
      return null;
  }
}

function pushRule(args, dir, ctx) {
  const block = (id, reason) => ({ id: `git.push-${id}`, reason });
  if (hasLong(args, ['--force', '--force-with-lease', '--force-if-includes', '--delete', '--mirror', '--all', '--prune', '--branches', '--no-verify']) || shortCluster(args, 'fd'))
    return block('force-delete', 'force push, delete, mirror, --all and --prune are forbidden (row 31)');
  let repoGiven = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (isLong(a, '--repo')) {
      repoGiven = true;
      if (!a.includes('=')) i++;
    } else if (['-o', '--push-option', '--receive-pack', '--exec'].includes(a)) i++;
    else if (!a.startsWith('-')) pos.push(a);
  }
  const refspecs = repoGiven ? pos : pos.slice(1);
  const current = () => String(ctx.currentBranch(dir)).toLowerCase();
  if (!refspecs.length && current() === 'main') return block('main', 'pushing from main is forbidden (row 31)');
  for (const r of refspecs) {
    if (r.startsWith('+') || r.startsWith(':')) return block('force-delete', 'forced or deleting refspec (row 31)');
    let dst = (r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r).toLowerCase().replace(/^(refs\/)?heads\//, '');
    if (dst === 'head' || dst === '@') dst = current();
    if (dst === 'main' || dst === 'master') return block('main', 'pushing to main is forbidden (row 31)');
  }
  return null;
}

// ---------------------------------------------------------------- other commands

const DB_SCRIPTS = new Set(['db:migrate', 'db:seed', 'db:local', 'db:provision-role', 'db:reset-app-password']);

function otherRule(words) {
  const head = exeName(words[0] || '');
  const w = words.map((x) => x.toLowerCase());
  if (['docker', 'docker-compose', 'podman', 'nerdctl'].includes(head)) return { id: 'docker', reason: 'Docker needs G-DOCKER (row 37)' };
  if (head === 'gh') {
    if (w[1] === 'pr' && w[2] === 'merge') return { id: 'gh.pr-merge', reason: 'merging needs the founder (row 33)' };
    if (w[1] === 'repo' && ['delete', 'archive', 'rename', 'edit'].includes(w[2])) return { id: 'gh.repo', reason: 'repository settings need G-POL (FQ-5)' };
    if (w[1] === 'api') {
      // Read-only GET only: any method option, field, input or graphql endpoint counts as a write.
      const write = w.slice(2).some((x) => /^(-x|--method|-f|--field|--raw-field|--input)/.test(x) && !/^(-x|--method)=?get$/.test(x)) ||
        w.slice(2).some((x, k, arr) => /^(-x|--method)$/.test(x) && (arr[k + 1] || '') !== 'get') ||
        w.includes('graphql') || w.some((x) => x.includes('/merge'));
      if (write) return { id: 'gh.api-write', reason: 'GitHub writes through the API need G-POL or the founder (FQ-5, row 33)' };
    }
  }
  if (['npm', 'pnpm', 'yarn', 'bun', 'node', 'npx', 'corepack'].includes(head) && w.some((x) => DB_SCRIPTS.has(x)))
    return { id: 'npm.db', reason: 'database scripts need G-SCHEMA or G-DATA (rows 14, 15)' };
  if (['npx', 'tsx', 'ts-node', 'node', 'bun', 'deno'].includes(head) && w.some((x) => /packages[\\/]db[\\/].*(migrat|seed|provision|reset)/.test(x)))
    return { id: 'db.script', reason: 'running database scripts directly needs G-SCHEMA or G-DATA (rows 14, 15)' };
  return null;
}

// ---------------------------------------------------------------- read-only heuristics for policy files

const READONLY_HEADS = new Set([
  'grep', 'rg', 'cat', 'head', 'tail', 'wc', 'sha256sum', 'md5sum', 'ls', 'diff', 'file', 'stat', 'echo', 'printf',
  'cd', 'pwd', 'test', '[', 'true', 'for', 'done', 'fi', 'get-content', 'gc', 'select-string', 'sls', 'get-filehash',
  'get-childitem', 'gci', 'dir', 'type', 'set-location',
]);
const READONLY_GIT = new Set(['diff', 'show', 'log', 'status', 'ls-files', 'grep', 'blame', 'rev-parse', 'cat-file', 'ls-tree']);
/** `<tool> --version` is read-only for these tools (A2.3 false positive). */
const VERSION_HEADS = new Set(['git', 'node', 'npm', 'npx', 'claude', 'pwsh', 'python', 'python3']);
/** Redirections that discard or merge output and write no file: 2>&1, >/dev/null, 2>$null, >NUL (A2.3 false positive). */
const HARMLESS_REDIRECT = /^\d?>>?(&\d|\/dev\/null|nul|\$null)$/i;
// Writes: > and >> (not 2>&1), N> and N>> to a file (not to /dev/null, nul or $null), &> and &>>
// (both streams to a file), >&file (not >&2 or >&-).
const WRITE_OP = /(^|[^0-9&>-])>>?(?![&>])|\d>>?(?!&|\s*(\/dev\/null|nul|\$null)(?=$|[\s;|&)]))|&>>?|>&(?![0-9-])|\btee\b|out-file|set-content|add-content|copy-item|move-item|remove-item|rename-item|new-item|\bsed\s+(-[a-z]*i|--in-place)|\b(mv|cp|rm|ln|touch|truncate|dd|install|rsync)\b|\bgit\s+(add|rm|mv|checkout|restore|apply|stash)\b/i;

function isReadOnlySegment(rawWords) {
  const words = rawWords.filter((w) => !HARMLESS_REDIRECT.test(w));
  if (!words.length) return true;
  const head = exeName(words[0]);
  if (words.length === 2 && words[1] === '--version' && VERSION_HEADS.has(head)) return true;
  if (head === 'git') {
    const { sub, args } = parseGit(words);
    return READONLY_GIT.has(sub) && !args.some((x) => x.startsWith('--output') || x === '-o');
  }
  if (head === 'find') return !words.some((x) => /^-(delete|exec|execdir|ok|fprint)/.test(x));
  if (head === 'node' && words[1] === '--test') return words.slice(2).every((x) => x.startsWith('-') || /^\.?\.?[\\/]?\.claude[\\/]hooks([\\/]|$)/i.test(x));
  return READONLY_HEADS.has(head);
}

// ---------------------------------------------------------------- evaluation

/**
 * Evaluate one shell command string. Returns a block decision or null. Git actions that need the
 * founder's approval are added to ctx.asks (when given); a block anywhere in the command wins.
 */
export function evaluateShell(rawCmd, ctx, depth = 0) {
  if (depth > 4) return { id: 'shell.nesting', reason: 'nested commands too deep to inspect' };
  let raw = String(rawCmd);
  raw = ctx.isPowerShell ? raw.replace(/`\r?\n/g, ' ') : raw.replace(/\\\r?\n/g, ' ');
  const { cmd, fed } = stripHereDocs(raw, ctx.isPowerShell);

  for (const f of fed) {
    if (f.interpreter === 'xargs') return { id: 'shell.xargs-heredoc', reason: 'a heredoc fed to xargs builds a command that cannot be inspected' };
    if (SHELL_INTERPRETERS.has(f.interpreter)) {
      const r = evaluateShell(f.body, ctx, depth + 1);
      if (r) return r;
    } else {
      const t = pathText(f.body);
      const hit = firstMatch(SECRET_PATTERNS, t) || firstMatch(POLICY_PATTERNS, t);
      if (hit) return { id: hit.id, reason: `a ${f.interpreter} script names a protected path` };
    }
  }

  if (/git_config_(count|key_|value_|parameters|global|system)|git_dir=|git_work_tree=/i.test(cmd))
    return { id: 'git.config-env', reason: 'git configuration through environment variables can run another command (hard limit 4)' };

  const ps = ctx.isPowerShell;
  const segs = pipeSegments(cmd);
  const segments = segs.map((s) => s.seg);
  const segWords = segments.map((s) => commandWords(s, ps));
  const allWords = segments.flatMap((s) => tokenize(s, ps));
  // Path checks read the raw text and the words as the shell would build them (quotes joined, escapes removed).
  const text = pathText(cmd) + ' ' + pathText(allWords.join(' ')) + (ctx.cwd ? ' ' + pathText(ctx.cwd) : '');
  const secret = firstMatch(SECRET_PATTERNS, text) || (globNames(allWords, SECRET_NAMES) && { id: 'path.glob' });
  if (secret) return { id: secret.id, reason: 'secrets, local-only files and the two protected files are never touched (hard limits 7, 11)' };

  const policy = firstMatch(POLICY_PATTERNS, text) || (globNames(allWords, POLICY_NAMES) && { id: 'policy.glob' });
  if (policy && (WRITE_OP.test(cmd) || WRITE_OP.test(allWords.join(' ')) || !segWords.every((w) => isReadOnlySegment(w))))
    return { id: policy.id, reason: 'agent policy files are changed only by the founder (row 9, hard limit 2)' };

  for (const sub of substitutions(cmd, ctx.isPowerShell)) {
    const r = evaluateShell(sub, ctx, depth + 1);
    if (r) return r;
  }

  for (const { seg, piped } of segs) {
    let words = commandWords(seg, ps);
    let nested = false;
    for (let guard = 0; guard < 6 && words.length; guard++) {
      const s = stdinRule(words, piped);
      if (s) return s;
      const u = unwrap(words);
      if (!u) break;
      if (u.block) return u.block;
      if (u.cmd !== undefined) {
        const r = evaluateShell(u.cmd, ctx, depth + 1);
        if (r) return r;
        nested = true;
        break;
      }
      words = u.words;
    }
    if (nested || !words.length) continue;
    const s = stdinRule(words, piped);
    if (s) return s;
    const isGit = exeName(words[0]) === 'git';
    const r = isGit ? gitRule(words, ctx) : otherRule(words);
    if (r) return r;
    if (isGit && ctx.asks) {
      const { sub, args } = parseGit(words);
      if (askGit(sub, args)) ctx.asks.push({ id: `git.ask-${sub}`, reason: `git ${sub} needs the founder's approval for this action (OP-1, ADR-021)` });
    }
  }
  return null;
}

const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'mcp__terminal__run_in_terminal']);
/** Permission modes in which an "ask" decision shows the founder a prompt. */
const PROMPTING_MODES = new Set(['default', 'acceptEdits', 'plan']);

/** Evaluate a PreToolUse hook input. Returns { decision: 'allow' | 'ask' | 'block', id?, reason? }. */
export function evaluate(input, ctx) {
  if (!input || typeof input !== 'object' || typeof input.tool_name !== 'string')
    return { decision: 'block', id: 'input.invalid', reason: 'hook input could not be read' };
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  const projectDir = ctx.projectDir;

  if (SHELL_TOOLS.has(tool)) {
    if (typeof ti.command !== 'string') return { decision: 'block', id: 'input.invalid', reason: 'no command' };
    // A session whose working directory is a policy directory (e.g. after `cd .claude`) counts as naming it.
    const cwd = typeof input.cwd === 'string' && POLICY_PATTERNS.some((x) => x.re.test(pathText(input.cwd))) ? input.cwd : undefined;
    const asks = [];
    const r = evaluateShell(ti.command, { ...ctx, isPowerShell: tool === 'PowerShell', cwd, asks });
    if (r) return { decision: 'block', ...r };
    if (asks.length) {
      // An ask reaches the founder only in a mode that shows prompts; in auto (the app may approve on its own),
      // bypass or an unknown mode the action is blocked instead (A2.2b live check: no prompt in auto mode).
      if (PROMPTING_MODES.has(input.permission_mode)) return { decision: 'ask', id: asks[0].id, reason: asks[0].reason };
      return {
        decision: 'block',
        id: `${asks[0].id}-unprompted`,
        reason: `${asks[0].reason}; the permission mode "${String(input.permission_mode)}" does not show the founder a prompt: switch the session to Ask permissions (default mode) for this step`,
      };
    }
    return { decision: 'allow' };
  }

  const p = ti.file_path ?? ti.notebook_path ?? ti.path;
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    if (typeof p !== 'string') return { decision: 'block', id: 'input.invalid', reason: 'no file path' };
    const n = normalisePath(p, projectDir);
    const hit = firstMatch(SECRET_PATTERNS, n) || firstMatch(POLICY_PATTERNS, n);
    return hit ? { decision: 'block', id: hit.id, reason: 'this file is never edited by an agent (hard limits 2, 7, 11)' } : { decision: 'allow' };
  }
  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    const parts = [p, ti.glob, ti.pattern && tool === 'Glob' ? ti.pattern : undefined].filter((x) => typeof x === 'string');
    for (const part of parts) {
      const hit = firstMatch(SECRET_PATTERNS, normalisePath(part, projectDir));
      if (hit) return { decision: 'block', id: hit.id, reason: 'secrets and protected files are never read (row 1, hard limit 7)' };
    }
    return { decision: 'allow' };
  }
  return { decision: 'allow' };
}

// ---------------------------------------------------------------- runtime

function runtimeContext(projectDir) {
  const resolveDir = (dir) => (dir ? (isAbsolute(dir) ? dir : join(projectDir, dir)) : projectDir);
  return {
    projectDir,
    currentBranch: (dir) => {
      try {
        return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: resolveDir(dir), timeout: 3000, encoding: 'utf8' }).trim();
      } catch {
        return 'main'; // unknown branch: assume main, so the push is blocked (fail closed)
      }
    },
    isFile: (p, dir) => {
      try {
        return statSync(join(resolveDir(dir), p)).isFile();
      } catch {
        return false;
      }
    },
    isDirectory: (p, dir) => {
      try {
        return statSync(join(resolveDir(dir), p)).isDirectory();
      } catch {
        return false;
      }
    },
  };
}

const redact = (s) => String(s).replace(/\b([A-Za-z_][A-Za-z0-9_]*)=\S+/g, '$1=***');

function audit(projectDir, entry) {
  try {
    const dir = join(projectDir, '.local');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'agent-audit.log'), JSON.stringify(entry) + '\n');
  } catch {
    // The audit log is best effort; the decision does not depend on it.
  }
}

/** Parses `--name=value` options; anything else is an error, so a typo in the registration fails closed. */
export function parseOptions(argv) {
  const opts = {};
  for (const a of argv) {
    const m = /^--(project|source)=(.+)$/.exec(a);
    if (!m) throw new Error(`unknown option ${a}`);
    opts[m[1]] = m[2];
  }
  return opts;
}

/** True when `dir` is `root` or inside it (case-insensitive, either slash). */
export function isInside(dir, root) {
  const norm = (s) => pathText(s).replace(/\/+$/, '');
  const d = norm(dir);
  const r = norm(root);
  return r !== '' && (d === r || d.startsWith(r + '/'));
}

async function main() {
  const opts = parseOptions(process.argv.slice(2));
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  if (opts.project && !isInside(projectDir, opts.project)) process.exit(0);
  const result = evaluate(input, runtimeContext(projectDir));
  const target = input?.tool_input?.command ?? input?.tool_input?.file_path ?? '';
  audit(projectDir, {
    time: new Date().toISOString(),
    ...(opts.source ? { source: opts.source } : {}),
    tool: input?.tool_name,
    decision: result.decision,
    rule: result.id,
    target: redact(String(target).slice(0, 200)),
  });
  if (result.decision === 'block') {
    process.stderr.write(`Blocked by pre-tool-guard (ADR-021) [${result.id}]: ${result.reason}\n`);
    process.exit(2);
  }
  if (result.decision === 'ask') {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `pre-tool-guard (ADR-021) [${result.id}]: ${result.reason}`,
      },
    }) + '\n');
    process.exit(0);
  }
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    process.stderr.write(`Blocked by pre-tool-guard (ADR-021) [guard.error]: the guard failed (${e?.message ?? e}); failing closed (FQ-6)\n`);
    process.exit(2);
  });
}
