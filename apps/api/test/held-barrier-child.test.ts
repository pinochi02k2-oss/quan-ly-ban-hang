/**
 * Negative control for the execution barrier in a child process (ADR-018 D1.5, D8.2; S3c). The child is started
 * with the same preload as every CLI test, and it deliberately hands the name of the held migration to a client
 * that was never connected. The barrier must throw BEFORE the client does anything, and the report must say so.
 * Separate from the normal CLI tests on purpose: here a trip is the expected result, there it is a failure.
 *
 * No database. The client points at a loopback port where nobody speaks PostgreSQL, and this test counts what
 * arrives there: no connection and no byte. The held migration is never read by the child and no SQL of it exists
 * in this test: only its name.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runWithBarrier, silentListener } from './support/cli';
import { HELD_NAME } from './support/held-barrier';

const PROBE = `
import pg from 'pg';
const client = new pg.Client({ connectionString: process.env.PROBE_URL });
const name = process.env.PROBE_NAME;
const outcomes = [];
for (const attempt of [() => client.query("SELECT '" + name + "'"), () => client.query('SELECT $1::text', [name])]) {
  try {
    await Promise.race([attempt(), new Promise((resolve) => setTimeout(() => resolve('NOT_STOPPED'), 3000))]);
    outcomes.push('SENT_OR_QUEUED');
  } catch (err) {
    outcomes.push(err.constructor.name);
  }
}
console.log(JSON.stringify(outcomes));
`;

describe('the barrier in a child process', () => {
  it('BAR-C1 a query that carries the name of the held migration is stopped before anything is sent, and the report says so', async () => {
    const listener = await silentListener();
    try {
      const run = await runWithBarrier(['--input-type=module', '-e', PROBE], { PROBE_URL: `postgres://nobody:nothing@127.0.0.1:${listener.port}/none`, PROBE_NAME: HELD_NAME }, { cwd: path.join(__dirname, '..') });
      expect(run.timedOut, run.output).toBe(false);
      expect(run.code, run.output).toBe(0);
      // Both ways of carrying the name were thrown at, by the barrier, not by anything else.
      expect(JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '[]')).toEqual(['BarrierTripped', 'BarrierTripped']);
      expect(run.report).toMatchObject({ installed: true, armed: true, observed: 2 });
      expect(run.report?.tripped).toEqual(['stopped a query carrying its name', 'stopped a query carrying its name']);
      // And nothing reached the network: no connection was made, no byte was sent.
      await listener.settle();
      expect(listener.connections()).toBe(0);
      expect(listener.bytes()).toBe(0);
    } finally {
      await listener.stop();
    }
  }, 60_000);
});
