/**
 * Preload for a child process of a test (`node --import <this file> ...`): puts the execution barrier of
 * held-barrier.ts in front of every query that the child sends (ADR-018 D1.5, D8.2), and writes what the barrier saw
 * to the file named by LSC_BARRIER_REPORT when the child exits. Test-only; never imported by production code.
 *
 * held-barrier.ts reads `__dirname`, which Vitest provides and a plain Node process does not, so it is set here
 * before the barrier is imported. held-barrier.ts itself is not changed.
 *
 * Fail closed: without the report file, or if the barrier cannot be installed, the child does not run.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const reportFile = process.env.LSC_BARRIER_REPORT;
if (!reportFile) throw new Error('LSC_BARRIER_REPORT must name the file the barrier report is written to');

(globalThis as unknown as Record<string, unknown>).__dirname = path.dirname(fileURLToPath(import.meta.url));
const { installHeldBarrier } = await import('./held-barrier.ts');

const barrier = installHeldBarrier();
const MARKS = ['begin', 'readonly', 'lock', 'history', 'commit'];

process.on('exit', () => {
  writeFileSync(
    reportFile,
    JSON.stringify({
      installed: true,
      // The function every client of this process calls is no longer the one `pg` shipped with.
      armed: (pg.Client.prototype as unknown as { query: unknown }).query !== barrier.originalQuery,
      observed: barrier.observed(),
      tripped: barrier.tripped(),
      seen: MARKS.filter((mark) => barrier.seen(mark)),
    }),
  );
});
