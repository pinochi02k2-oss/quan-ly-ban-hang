// Prints the Stryker result as Markdown (CI appends it to the job summary): score, then every
// mutant that survived or had no coverage, so weak tests can be fixed without downloading reports.
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2] ?? 'reports/mutation/mutation.json', 'utf8'));
const rows = [];
let killed = 0;
let total = 0;
for (const [file, f] of Object.entries(report.files)) {
  const lines = f.source.split('\n');
  for (const m of f.mutants) {
    if (m.status === 'Ignored' || m.status === 'CompileError') continue;
    total++;
    if (m.status === 'Killed' || m.status === 'Timeout') killed++;
    if (m.status !== 'Survived' && m.status !== 'NoCoverage') continue;
    const { start, end } = m.location;
    const original = start.line === end.line ? lines[start.line - 1].slice(start.column - 1, end.column - 1) : `${lines[start.line - 1].slice(start.column - 1)}…`;
    const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 120);
    rows.push(`| ${start.line}:${start.column} | ${m.status} | ${m.mutatorName} | \`${cell(original)}\` | \`${cell(m.replacement ?? '')}\` | ${file.split('/').pop()} |`);
  }
}
const score = total ? ((killed / total) * 100).toFixed(2) : 'n/a';
console.log(`## Mutation score: ${score} % (${killed} killed or timed out / ${total})\n`);
console.log(`${rows.length} surviving or uncovered mutants:\n`);
console.log('| Line | Status | Mutator | Original | Replacement | File |');
console.log('|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
