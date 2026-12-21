/** ONE-06 staging kit: the database override of the read-only commands (STAGING_RUNBOOK §8). No server. */
import { describe, expect, it } from 'vitest';
import { UsageError } from './cli/args.ts';
import { parseOnDatabaseArgs, READ_ONLY_COMMANDS, withDatabase } from './database-override.ts';

describe('on-database: a read-only command against another database of the same server', () => {
  it('replaces only the database name; host, port, user, password and options stay', () => {
    const out = new URL(withDatabase('postgres://postgres:s3cret@db.internal:5432/lsc?sslmode=no-verify', 'lsc_drill_copy'));
    expect(out.pathname).toBe('/lsc_drill_copy');
    expect([out.hostname, out.port, out.username, out.password, out.search]).toEqual(['db.internal', '5432', 'postgres', 's3cret', '?sslmode=no-verify']);
  });

  it('takes only the read-only commands', () => {
    expect(READ_ONLY_COMMANDS).toEqual(['migrate-status', 'preflight-0041', 'preflight-o08']);
    for (const command of READ_ONLY_COMMANDS) expect(parseOnDatabaseArgs(['lsc_drill_copy', command])).toEqual({ database: 'lsc_drill_copy', command });
    for (const command of ['migrate', 'provision-role', 'reset-app-password', 'load-admin-units', '../migrate', 'migrate.ts']) {
      expect(() => parseOnDatabaseArgs(['lsc_drill_copy', command])).toThrow(UsageError);
    }
  });

  it('refuses a database name that is not plain, and never echoes it', () => {
    for (const name of ['postgres://u:pw@h/x', 'lsc-copy', 'Lsc', 'a b', '', 'x'.repeat(64), 'lsc;drop']) {
      let message = '';
      try {
        parseOnDatabaseArgs([name, 'migrate-status']);
      } catch (e) {
        expect(e).toBeInstanceOf(UsageError);
        message = (e as Error).message;
      }
      expect(message).not.toBe('');
      if (name.length > 0) expect(message).not.toContain(name);
    }
    expect(() => parseOnDatabaseArgs(['lsc_drill_copy'])).toThrow(UsageError);
    expect(() => parseOnDatabaseArgs(['lsc_drill_copy', 'migrate-status', '--stop-before-held'])).toThrow(UsageError);
  });
});
