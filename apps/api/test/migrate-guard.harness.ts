/**
 * What the single-transaction runner decides without a server (ADR-018 D1, D2, Proposed), and the test-only barrier
 * that keeps the SQL of the held migration 0040 from ever being sent. No server is started here. Run only with
 * vitest.harness.config.ts.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import {
  commitFailureKind,
  commitReplyKind,
  MIGRATION_LOCK_CLASS,
  MIGRATION_LOCK_OBJECT,
  quietly,
  resolutionProblem,
  sessionRefusal,
} from '../../../packages/db/src/migrate-guard';
import { BarrierTripped, HELD_NAME, heldCoverage, installHeldBarrier, statementsOf, whyHeld } from './support/held-barrier';
import { stopAll } from './support/stop-all';

const MIGRATIONS = path.join(__dirname, '../../../packages/db/migrations');
const HELD_SQL = readFileSync(path.join(MIGRATIONS, HELD_NAME), 'utf8');

describe('the execution barrier for 0040 (no server)', () => {
  /** A stand-in for the pg client: if the barrier lets a query through, this counts it. */
  function stand() {
    const calls: unknown[][] = [];
    class Fake {
      query(...args: unknown[]) {
        calls.push(args);
        return 'reached';
      }
    }
    const barrier = installHeldBarrier(Fake.prototype as unknown as Parameters<typeof installHeldBarrier>[0]);
    return { calls, barrier, client: new Fake() };
  }

  it('RUN-00 covers every statement of 0040, by its content', () => {
    const coverage = heldCoverage();
    expect(coverage.statements).toBe(12);
    expect(coverage.uncovered).toEqual([]);
    expect(coverage.signatureLines).toBeGreaterThan(20);
  });

  it('RUN-00 stops the whole file, as a string and as a config object, before the original function', () => {
    const { calls, barrier, client } = stand();
    expect(() => client.query(HELD_SQL)).toThrow(BarrierTripped);
    expect(() => client.query({ text: HELD_SQL })).toThrow(BarrierTripped);
    expect(() => client.query({ text: HELD_SQL, values: [] })).toThrow(BarrierTripped);
    expect(calls).toEqual([]);
    expect(barrier.tripped()).toHaveLength(3);
    barrier.uninstall();
  });

  it('RUN-00 stops each statement of 0040 sent alone, so a runner that splits the file is caught too', () => {
    const { calls, barrier, client } = stand();
    for (const statement of statementsOf(HELD_SQL)) expect(() => client.query(statement), statement.slice(0, 60)).toThrow(BarrierTripped);
    expect(calls).toEqual([]);
    expect(barrier.tripped()).toHaveLength(12);
    barrier.uninstall();
  });

  it('RUN-00 stops the name of 0040 in a query or in its values', () => {
    const { calls, barrier, client } = stand();
    expect(() => client.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME])).toThrow(BarrierTripped);
    expect(() => client.query({ text: 'INSERT INTO t VALUES ($1)', values: [HELD_NAME] })).toThrow(BarrierTripped);
    expect(() => client.query(`SELECT '${HELD_NAME}'`)).toThrow(BarrierTripped);
    expect(calls).toEqual([]);
    barrier.uninstall();
  });

  it('RUN-00 lets every other migration and ordinary SQL through, and counts them', () => {
    const { calls, barrier, client } = stand();
    const others = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f !== HELD_NAME);
    expect(others).toHaveLength(39);
    for (const file of others) expect(client.query(readFileSync(path.join(MIGRATIONS, file), 'utf8')), file).toBe('reached');
    expect(client.query('SELECT 1')).toBe('reached');
    expect(calls).toHaveLength(40);
    expect(barrier.observed()).toBe(40);
    expect(barrier.tripped()).toEqual([]);
    barrier.uninstall();
  });

  it('RUN-00 recognises nothing else as held, and marks what the runner is expected to send', () => {
    expect(whyHeld('SELECT 1')).toBeUndefined();
    expect(whyHeld('CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$')).toBeUndefined();
    const { barrier, client } = stand();
    client.query('BEGIN');
    client.query('SELECT pg_catalog.pg_try_advisory_xact_lock(1280525056, 1) AS held');
    client.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', ['0001_foundation.sql']);
    client.query('COMMIT');
    expect(['begin', 'lock', 'history', 'commit'].every((mark) => barrier.seen(mark))).toBe(true);
    barrier.uninstall();
  });

  it('RUN-00 is installed on the pg client that the runner imports', () => {
    // The runner imports `pg` from packages/db; the test imports it from here. The same module, or the barrier would see nothing.
    const fromRunner = readFileSync(path.join(__dirname, '../../../packages/db/src/migrate.ts'), 'utf8');
    expect(fromRunner).toMatch(/import pg from 'pg'/);
    const installed = installHeldBarrier();
    expect(pg.Client.prototype.query).not.toBe(installed.originalQuery);
    installed.uninstall();
    expect(pg.Client.prototype.query).toBe(installed.originalQuery);
  });
});

describe('what the session must be, before anything is written (no server)', () => {
  it('RUN-07 a standby is refused, and so is an answer that cannot be read', () => {
    expect(sessionRefusal({ inRecovery: true, replicationRole: 'origin' })).toMatchObject({ code: 'STANDBY' });
    expect(sessionRefusal({ inRecovery: null, replicationRole: 'origin' })).toMatchObject({ code: 'STANDBY' });
    expect(sessionRefusal({ inRecovery: false, replicationRole: 'origin' })).toBeUndefined();
  });

  it.each(['replica', 'local', 'ORIGIN', ' origin', '', null])('RUN-07 session_replication_role %j is refused', (role) => {
    expect(sessionRefusal({ inRecovery: false, replicationRole: role })).toMatchObject({ code: 'REPLICATION_ROLE' });
  });

  it('the advisory lock key is the two-integer form "LSC\\0", 1', () => {
    expect(MIGRATION_LOCK_CLASS).toBe(1280525056);
    expect(MIGRATION_LOCK_CLASS).toBe(0x4c534300);
    expect(MIGRATION_LOCK_OBJECT).toBe(1);
  });
});

describe('name resolution for a migration (no server)', () => {
  const good = { currentSchema: 'public', creationSchemas: ['public'], searchSchemas: ['pg_catalog', 'public'] };

  it('RUN-07 accepts public first, pg_catalog implicitly before it, and a temporary schema only after it', () => {
    expect(resolutionProblem(good)).toBeUndefined();
    expect(resolutionProblem({ ...good, searchSchemas: ['pg_catalog', 'public', 'pg_temp_3'] })).toBeUndefined();
  });

  it.each([
    ['another current schema', { ...good, currentSchema: 'evil' }],
    ['no current schema', { ...good, currentSchema: null }],
    ['another schema to create in', { ...good, creationSchemas: ['evil', 'public'] }],
    ['another schema in the path', { ...good, searchSchemas: ['pg_catalog', 'evil', 'public'] }],
    ['the temporary schema first', { ...good, searchSchemas: ['pg_catalog', 'pg_temp_3', 'public'] }],
    ['the temporary schema before public', { ...good, searchSchemas: ['pg_temp_3', 'pg_catalog', 'public'] }],
    ['pg_catalog after public', { ...good, searchSchemas: ['public', 'pg_catalog'] }],
    ['no pg_catalog', { ...good, searchSchemas: ['public'] }],
    ['no public', { ...good, searchSchemas: ['pg_catalog'] }],
  ])('RUN-07 refuses %s', (_label, resolution) => {
    expect(resolutionProblem(resolution)).toEqual(expect.any(String));
  });
});

describe('what the answer to COMMIT means (no server)', () => {
  const database = (severity: string) => Object.assign(new pg.DatabaseError('failed', 10, 'error'), { severity, code: '40001' });

  it('RUN-06 an ERROR answer from the server means it was not committed', () => {
    expect(commitFailureKind(database('ERROR'))).toBe('NOT_COMMITTED');
  });

  it.each([
    ['a FATAL answer', database('FATAL')],
    ['a PANIC answer', database('PANIC')],
    ['a reset connection', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['a connection ended without a word', new Error('Connection terminated unexpectedly')],
    ['something that is not an error object', 'closed'],
  ])('RUN-06 %s is not known', (_label, error) => {
    expect(commitFailureKind(error)).toBe('UNKNOWN');
  });

  it('RUN-06 only the command tag COMMIT is a commit; ROLLBACK or nothing is not', () => {
    expect(commitReplyKind('COMMIT')).toBe('COMMITTED');
    expect(commitReplyKind('ROLLBACK')).toBe('NOT_COMMITTED');
    expect(commitReplyKind(undefined)).toBe('NOT_COMMITTED');
  });
});

describe('what a logger can do after the transaction is over (no server)', () => {
  it('RUN-08 a logger that throws is not heard of again, and a working one gets its message once', () => {
    const heard: string[] = [];
    expect(() =>
      quietly(() => {
        throw new Error('the logger failed');
      }, 'applied 0001_foundation.sql'),
    ).not.toThrow();
    quietly((message) => heard.push(message), 'applied 0001_foundation.sql');
    expect(heard).toEqual(['applied 0001_foundation.sql']);
  });
});

describe('the test support that removes servers and tells what the barrier saw (no server)', () => {
  it('RUN-10 stopAll() tries every server even when an earlier one fails, and reports each failure', async () => {
    const stopped: string[] = [];
    const server = (name: string, fails: boolean) => ({
      async stop() {
        stopped.push(name);
        if (fails) throw new Error(`${name} did not stop`);
      },
    });
    const outcome = await stopAll([server('first', true), undefined, server('second', false), server('third', true)]).then(
      () => undefined,
      (err: unknown) => err as AggregateError,
    );
    expect(stopped).toEqual(['first', 'second', 'third']);
    expect(outcome).toBeInstanceOf(AggregateError);
    expect(outcome!.errors.map((e: Error) => e.message)).toEqual(['first did not stop', 'third did not stop']);
    expect(outcome!.message).toMatch(/2 of 3 disposable servers were not removed/);
  });

  it('RUN-10 stopAll() says nothing when all stop', async () => {
    await expect(stopAll([{ stop: async () => {} }, undefined])).resolves.toBeUndefined();
  });

  it('RUN-10 the barrier can forget what it saw, to ask the question again for the next test', () => {
    class Fake {
      query() {
        return 'reached';
      }
    }
    const barrier = installHeldBarrier(Fake.prototype as unknown as Parameters<typeof installHeldBarrier>[0]);
    const client = new Fake();
    client.query.call(client);
    const asked = (text: string) => (Fake.prototype as unknown as { query: (t: string) => unknown }).query.call(client, text);
    asked('BEGIN');
    expect(barrier.seen('begin')).toBe(true);
    barrier.resetMarks();
    expect(barrier.seen('begin')).toBe(false);
    asked('BEGIN');
    expect(barrier.seen('begin')).toBe(true);
    barrier.uninstall();
  });
});
