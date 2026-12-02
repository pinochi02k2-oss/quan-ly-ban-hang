/**
 * The arguments, the exit codes and the failure line of db:migrate and db:migrate:status (ADR-018 D1.4, D1.5; S3c),
 * and what the commands do before they reach a database. No database: the one connection string used points at a
 * loopback port where nobody speaks PostgreSQL, and the tests count what arrives there (nothing).
 */
import { describe, expect, it } from 'vitest';
import {
  cliWording,
  EXIT,
  exitCodeOf,
  flagWording,
  failureLine,
  hintFor,
  parseMigrateArgs,
  parseStatusArgs,
  STOP_FLAG,
  UsageError,
} from '../../../packages/db/src/cli/args';
import { MigrationFailed, MigrationRefused, OutcomeUnknown } from '../../../packages/db/src/migrate-guard';
import { runCli, silentListener } from './support/cli';

describe('the arguments of db:migrate', () => {
  it('ARG-01 none means no stop; the one flag, once, means stop', () => {
    expect(parseMigrateArgs([])).toEqual({ stopBeforeHeld: false });
    expect(parseMigrateArgs([STOP_FLAG])).toEqual({ stopBeforeHeld: true });
  });

  it('ARG-02 anything else is a usage error: other flags, values, repeats, other spellings, a held name', () => {
    for (const argv of [
      ['--apply-held'],
      ['--stop-before-held=true'],
      ['--stop-before-held', '--stop-before-held'],
      ['--STOP-BEFORE-HELD'],
      ['stop-before-held'],
      ['-h'],
      ['0040_function_relation_qualification.sql'],
      ['--stop-before-held', '--sha256', '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98'],
    ]) {
      expect(() => parseMigrateArgs(argv), argv.join(' ')).toThrow(UsageError);
    }
  });

  it('ARG-03 nothing outside the command line turns it on: the parser reads no environment', () => {
    const before = { ...process.env };
    process.env.STOP_BEFORE_HELD = '1';
    process.env.LSC_STOP_BEFORE_HELD = '1';
    process.env.CI = 'true';
    process.env.NODE_ENV = 'test';
    try {
      expect(parseMigrateArgs([])).toEqual({ stopBeforeHeld: false });
    } finally {
      for (const key of ['STOP_BEFORE_HELD', 'LSC_STOP_BEFORE_HELD', 'CI', 'NODE_ENV']) {
        if (before[key] === undefined) delete process.env[key];
        else process.env[key] = before[key];
      }
    }
  });

  it('ARG-04 db:migrate:status takes no argument', () => {
    expect(() => parseStatusArgs([])).not.toThrow();
    expect(() => parseStatusArgs([STOP_FLAG])).toThrow(UsageError);
  });

  it('ARG-05 a usage error names the position of the argument and never its value', () => {
    const marker = 'marker-5c91d7';
    const url = `postgres://admin:${marker}@127.0.0.1:5432/db`;
    const messageOf = (run: () => void) => {
      try {
        run();
      } catch (err) {
        return (err as Error).message;
      }
      return 'did not throw';
    };
    expect(messageOf(() => parseMigrateArgs([url]))).toBe('unknown argument at position 1');
    expect(messageOf(() => parseMigrateArgs([STOP_FLAG, url]))).toBe('unknown argument at position 2');
    expect(messageOf(() => parseMigrateArgs([`--${marker}`]))).not.toContain(marker);
    expect(messageOf(() => parseStatusArgs([url]))).toBe('unknown argument at position 1');
    expect(messageOf(() => parseMigrateArgs([STOP_FLAG, STOP_FLAG]))).not.toContain(marker);
  });
});

describe('the exit codes and the failure line', () => {
  it('EXIT-01 the code of each kind of failure', () => {
    expect(EXIT).toEqual({ OK: 0, ERROR: 1, USAGE: 2, REFUSED: 3, OUTCOME_UNKNOWN: 4 });
    expect(exitCodeOf(new UsageError('x'))).toBe(2);
    expect(exitCodeOf(new MigrationRefused('HELD_PENDING', 'x'))).toBe(3);
    for (const code of ['REJECTED', 'LOCKED', 'STANDBY', 'REPLICATION_ROLE', 'SEARCH_PATH', 'SCHEMA_STATE', 'FINGERPRINT'] as const) {
      expect(exitCodeOf(new MigrationRefused(code, 'x')), code).toBe(3);
    }
    expect(exitCodeOf(new OutcomeUnknown('the connection ended'))).toBe(4);
    expect(exitCodeOf(new MigrationFailed('Migration 0001 failed'))).toBe(1);
    expect(exitCodeOf(new Error('connect ECONNREFUSED'))).toBe(1);
    expect(exitCodeOf('not an error')).toBe(1);
  });

  it('EXIT-02 the failure line is the message only: not the cause, not the connection string', () => {
    const marker = 'marker-9f3a1c';
    const cause = Object.assign(new Error(`could not connect to postgres://admin:${marker}@127.0.0.1:1/db`), { connectionString: `postgres://admin:${marker}@x/y` });
    for (const err of [new MigrationFailed('Migration 0002 failed: syntax error', { cause }), new Error('connection failed', { cause }), new MigrationRefused('LOCKED', 'another session holds the lock')]) {
      expect(failureLine(err)).not.toContain(marker);
    }
    expect(failureLine(new MigrationRefused('LOCKED', 'another session holds the lock'))).toMatch(/^migration refused: LOCKED:/);
    expect(failureLine(new OutcomeUnknown('x'))).toContain('OUTCOME_UNKNOWN');
  });

  it('EXIT-04 the command shows the flag, never the name of the option in code, and no code twice', () => {
    // The text of the refusal of the library for a pending held migration (migrate-inspect.ts, refusalOf).
    const refusal = new MigrationRefused(
      'HELD_PENDING',
      '0040_function_relation_qualification.sql is held and pending; nothing was applied. Use stopBeforeHeld to apply only what comes before it.',
    );
    const shown = cliWording(refusal.code, refusal.message);
    expect(shown).not.toContain('stopBeforeHeld');
    expect(shown).not.toContain('HELD_PENDING');
    expect(shown).toBe(
      '0040_function_relation_qualification.sql is held and pending; nothing was applied. Run db:migrate with --stop-before-held to apply only what comes before it.',
    );
    // db:migrate keeps the code in its line, once, and the same wording.
    const line = failureLine(refusal);
    expect(line).toMatch(/^migration refused: HELD_PENDING: 0040/);
    expect(line.split('HELD_PENDING').length - 1).toBe(1);
    expect(line).not.toContain('stopBeforeHeld');
    expect(line).toContain('Run db:migrate with --stop-before-held');
    // Another detail is shown as it is, but for the code that the command prints beside it.
    expect(cliWording('REJECTED', 'REJECTED: HISTORY_UNKNOWN 0001_x.sql')).toBe('HISTORY_UNKNOWN 0001_x.sql');
    expect(cliWording('LOCKED', 'another session holds the migration lock')).toBe('another session holds the migration lock');
    expect(flagWording('stopBeforeHeld')).toBe('--stop-before-held');
  });

  it('EXIT-03 only a pending held migration gets a hint, and it names the flag, not a way around the refusal', () => {
    expect(hintFor(new MigrationRefused('HELD_PENDING', 'x'))).toContain(STOP_FLAG);
    expect(hintFor(new MigrationRefused('REJECTED', 'x'))).toBeUndefined();
    expect(hintFor(new Error('x'))).toBeUndefined();
  });
});

describe('the commands before they reach a database', () => {
  it('CLI-A1 a wrong argument ends with 2 before any setting is read and before any connection is made', async () => {
    const listener = await silentListener();
    try {
      const marker = 'marker-77d0e2';
      const url = `postgres://admin:${marker}@127.0.0.1:${listener.port}/db`;
      for (const [command, args] of [
        ['migrate', ['--apply-held']],
        ['migrate', ['--stop-before-held', '--stop-before-held']],
        ['migrate-status', ['--stop-before-held']],
      ] as const) {
        const run = await runCli(command, [...args], { DATABASE_ADMIN_URL: url, APP_DB_PASSWORD: 'test-password-1' });
        expect(run.code, `${command} ${args.join(' ')}: ${run.output}`).toBe(2);
        expect(run.output).toContain('usage: db:migrate');
        expect(run.output).not.toContain(marker);
        expect(run.report, 'the barrier report').toMatchObject({ installed: true, armed: true, observed: 0, tripped: [] });
      }
      await listener.settle();
      expect(listener.connections()).toBe(0);
      expect(listener.bytes()).toBe(0);
    } finally {
      await listener.stop();
    }
  }, 60_000);

  it('CLI-A3 a connection string given as an argument is not printed: usage error 2, no connection, in either command', async () => {
    const listener = await silentListener();
    try {
      const marker = 'marker-b83e40';
      const env = { DATABASE_ADMIN_URL: `postgres://admin:other@127.0.0.1:${listener.port}/db`, APP_DB_PASSWORD: 'test-password-1' };
      for (const [command, args] of [
        ['migrate', [`postgres://admin:${marker}@127.0.0.1:${listener.port}/db`]],
        ['migrate', ['--stop-before-held', `postgres://admin:${marker}@127.0.0.1:${listener.port}/db`]],
        ['migrate-status', [`postgres://admin:${marker}@127.0.0.1:${listener.port}/db`]],
      ] as const) {
        const run = await runCli(command, [...args], env);
        expect(run.code, `${command}: ${run.stderr.replaceAll(marker, '<marker>')}`).toBe(2);
        expect(run.stderr).toContain('unknown argument at position');
        expect(run.stderr, 'stderr').not.toContain(marker);
        expect(run.stdout, 'stdout').not.toContain(marker);
        expect(run.report, 'the barrier report').toMatchObject({ installed: true, armed: true, observed: 0, tripped: [] });
      }
      await listener.settle();
      expect(listener.connections()).toBe(0);
    } finally {
      await listener.stop();
    }
  }, 60_000);

  it('CLI-A2 a missing setting ends with 1 and says which, without a connection', async () => {
    const listener = await silentListener();
    try {
      const url = `postgres://admin:secret@127.0.0.1:${listener.port}/db`;
      const noUrl = await runCli('migrate', [], { DATABASE_ADMIN_URL: undefined, APP_DB_PASSWORD: 'test-password-1' });
      expect([noUrl.code, noUrl.output]).toEqual([1, expect.stringContaining('DATABASE_ADMIN_URL and APP_DB_PASSWORD must be set')]);
      const noPassword = await runCli('migrate', ['--stop-before-held'], { DATABASE_ADMIN_URL: url, APP_DB_PASSWORD: undefined });
      expect([noPassword.code, noPassword.output]).toEqual([1, expect.stringContaining('DATABASE_ADMIN_URL and APP_DB_PASSWORD must be set')]);
      const noUrlStatus = await runCli('migrate-status', [], { DATABASE_ADMIN_URL: undefined });
      expect([noUrlStatus.code, noUrlStatus.output]).toEqual([1, expect.stringContaining('DATABASE_ADMIN_URL must be set')]);
      for (const run of [noUrl, noPassword, noUrlStatus]) {
        expect(run.output).not.toContain('secret');
        expect(run.report, 'the barrier report').toMatchObject({ installed: true, armed: true, observed: 0, tripped: [] });
      }
      await listener.settle();
      expect(listener.connections()).toBe(0);
    } finally {
      await listener.stop();
    }
  }, 60_000);
});
