/**
 * PRV-01..PRV-30: provisioning of the application role and the reset of its password (ADR-018 D3, S4.3), against a
 * stand-in for the server that records every statement and keeps a small catalog. No database. The branches that
 * need a real server (the first judge of a verifier is PostgreSQL itself) are in
 * apps/api/test/provision-role.harness.ts.
 */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { MigrationFailed, MigrationRefused, OutcomeUnknown } from './migrate-guard.ts';
import { ATTRIBUTE_CLAUSE, maintenanceUrl, PROVISION_LOCK_OBJECT, runProvisioning, type ProvisionOptions } from './provision.ts';
import { ROLE_CATALOG_SQL } from './role-catalog.ts';
import { evaluateRolePolicy, type RolePolicyResult } from './role-policy.ts';
import { isRepairable, isRoleMissingOnly, RolePolicyRefused } from './role-refusal.ts';
import { VERIFIER_PATTERN } from './scram.ts';

const PASSWORD = 'Zq9-correct-horse-ZQ9';

interface Role {
  canLogin: boolean;
  isSuperuser: boolean;
  bypassRls: boolean;
  canCreateDb: boolean;
  canCreateRole: boolean;
  replication: boolean;
  inherit: boolean;
}
const POLICY: Role = { canLogin: true, isSuperuser: false, bypassRls: false, canCreateDb: false, canCreateRole: false, replication: false, inherit: false };

interface Membership {
  role: string;
  member: string;
}

interface World {
  role: Role | null;
  memberships: Membership[];
  superuser: boolean;
  inRecovery: boolean;
  replicationRole: string;
  lockFree: boolean;
  lockStillHeld: boolean;
  setting: { setting: string; source: string; context: string };
  catalogFails: boolean;
  /** CREATE ROLE leaves this membership behind (the automatic grant of a non-superuser creator). */
  createLeaves: Membership | undefined;
  writeError: Error | undefined;
  commitError: Error | undefined;
  lockRows: unknown[] | undefined;
  heldRows: unknown[] | undefined;
  sessionRows: unknown[] | undefined;
  settingRows: unknown[] | undefined;
  settingError: Error | undefined;
  commitReply: unknown;
  commitRejection: { value: unknown } | undefined;
  throwOn: ((text: string) => Error | undefined) | undefined;
}

const world = (over: Partial<World> = {}): World => ({
  role: { ...POLICY },
  memberships: [],
  superuser: true,
  inRecovery: false,
  replicationRole: 'origin',
  lockFree: true,
  lockStillHeld: true,
  setting: { setting: '4096', source: 'default', context: 'user' },
  catalogFails: false,
  createLeaves: undefined,
  writeError: undefined,
  commitError: undefined,
  lockRows: undefined,
  heldRows: undefined,
  sessionRows: undefined,
  settingRows: undefined,
  settingError: undefined,
  commitReply: undefined,
  commitRejection: undefined,
  throwOn: undefined,
  ...over,
});

/** A stand-in that answers what the provisioning sends, and records it. */
function standIn(state: World) {
  const log: string[] = [];
  const events: string[] = [];
  const row = (membership: Membership) => ({
    role: membership.role,
    roleOid: '10',
    member: membership.member,
    memberOid: '11',
    grantor: 'postgres',
    grantorOid: '12',
    adminOption: true,
    inheritOption: false,
    setOption: false,
  });
  const client = {
    host: '127.0.0.1',
    port: 5432,
    escapeLiteral: (value: string) => `'${value.replaceAll("'", "''")}'`,
    query: async (text: string, values?: unknown[]) => {
      log.push(text);
      const thrown = state.throwOn?.(text);
      if (thrown) throw thrown;
      if (text === ROLE_CATALOG_SQL) {
        events.push('catalog');
        if (state.catalogFails) throw Object.assign(new Error('boom'), { code: '42501' });
        const role = state.role ? { name: 'lsc_app', ...state.role } : null;
        return { rows: [{ server_version_num: '160016', role, memberships: state.memberships.map(row) }] };
      }
      if (text.includes('pg_try_advisory_xact_lock')) return { rows: state.lockRows ?? [{ held: state.lockFree }] };
      if (text.includes('pg_is_in_recovery')) return { rows: state.sessionRows ?? [{ in_recovery: state.inRecovery, replication_role: state.replicationRole, superuser: state.superuser }] };
      if (text.includes('pg_control_system')) return { rows: [{ system_identifier: '7000000000000000001', database_oid: '5', database: 'postgres' }] };
      if (text.includes('pg_settings')) {
        events.push('setting');
        expect(values).toEqual(['scram_iterations']);
        if (state.settingError) throw state.settingError;
        return { rows: state.settingRows ?? [state.setting] };
      }
      if (text.includes('pg_locks')) return { rows: state.heldRows ?? [{ held: state.lockStillHeld }] };
      if (text.startsWith('CREATE ROLE')) {
        events.push('write');
        if (state.writeError) throw state.writeError;
        state.role = { ...POLICY };
        if (state.createLeaves) state.memberships.push(state.createLeaves);
        return { rows: [] };
      }
      if (text.startsWith('ALTER ROLE')) {
        events.push('write');
        if (state.writeError) throw state.writeError;
        if (!text.includes('PASSWORD')) state.role = { ...POLICY };
        return { rows: [] };
      }
      if (text === 'COMMIT') {
        events.push('commit');
        if (state.commitError) throw state.commitError;
        if (state.commitRejection) throw state.commitRejection.value;
        return (state.commitReply ?? { rows: [], command: 'COMMIT' }) as { rows: unknown[]; command: string };
      }
      return { rows: [], command: text.split(' ')[0] };
    },
  } as unknown as pg.Client;
  const writes = () => log.filter((text) => /^(CREATE|ALTER) ROLE/.test(text));
  return { client, log, events, writes };
}

function options(over: Partial<ProvisionOptions> = {}) {
  const asked: string[] = [];
  const messages: string[] = [];
  const merged: ProvisionOptions = {
    getPassword: () => {
      asked.push('password');
      return PASSWORD;
    },
    log: (message) => messages.push(message),
    ...over,
  };
  return { options: merged, asked, messages };
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a failure');
}

describe('provision', () => {
  it('PRV-01 a role that meets the policy is left alone: no write, no password asked for, a rollback', async () => {
    const world1 = world();
    const { client, log, writes } = standIn(world1);
    const { options: opts, asked } = options();
    expect(await runProvisioning(client, 'provision', opts)).toBe('unchanged');
    expect(writes()).toEqual([]);
    expect(asked).toEqual([]);
    expect(log).toContain('ROLLBACK');
    expect(log).not.toContain('COMMIT');
    expect(log.slice(0, 3)).toEqual(['BEGIN', 'SET LOCAL search_path = pg_catalog, pg_temp', expect.stringContaining(`pg_try_advisory_xact_lock(1280525056, ${PROVISION_LOCK_OBJECT})`)]);
  });

  it('PRV-02 a missing role is created with a SCRAM verifier of the iterations of the server, read again, and committed', async () => {
    const w = world({ role: null, setting: { setting: '10000', source: 'configuration file', context: 'user' } });
    const { client, log, writes, events } = standIn(w);
    const { options: opts, asked } = options();
    expect(await runProvisioning(client, 'provision', opts)).toBe('created');
    expect(asked).toEqual(['password']);
    const [create] = writes();
    expect(create).toMatch(/^CREATE ROLE lsc_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD 'SCRAM-SHA-256\$10000:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+'$/);
    expect(writes()).toHaveLength(1);
    // The role is read, the setting is read, the role is created, and the role is read again before COMMIT.
    expect(events).toEqual(['catalog', 'setting', 'write', 'catalog', 'commit']);
    expect(log.at(-1)).toBe('COMMIT');
  });

  it('PRV-03 the password is asked for after the role is read and the setting accepted, and never before', async () => {
    const w = world({ role: null });
    const { client, events } = standIn(w);
    const order: string[] = [];
    const opts: ProvisionOptions = {
      getPassword: () => {
        order.push(`password after ${events.join(',')}`);
        return PASSWORD;
      },
    };
    await runProvisioning(client, 'provision', opts);
    expect(order).toEqual(['password after catalog,setting']);
  });

  it('PRV-04 no password set: the role is not created, a rollback, an ordinary error that says what to set', async () => {
    const { client, log, writes } = standIn(world({ role: null }));
    const error = await failure(runProvisioning(client, 'provision', { getPassword: () => undefined }));
    expect(error).toBeInstanceOf(MigrationFailed);
    expect(error.message).toContain('APP_DB_PASSWORD must be set to create the role');
    expect(writes()).toEqual([]);
    expect(log).toContain('ROLLBACK');
    expect(log).not.toContain('COMMIT');
  });

  it('PRV-05 a password that is too short, has a space or is not ASCII is refused before any write, and is not in the message', async () => {
    for (const bad of ['short', 'has a space inside!', 'café-café-café-']) {
      const { client, writes } = standIn(world({ role: null }));
      const error = await failure(runProvisioning(client, 'provision', { getPassword: () => bad }));
      expect(error).toBeInstanceOf(MigrationFailed);
      expect(error.message).not.toContain(bad);
      expect(writes()).toEqual([]);
    }
  });

  it('PRV-06 attributes that are wrong are not restated without --repair-attributes: refused, no write, no password asked for', async () => {
    const { client, writes } = standIn(world({ role: { ...POLICY, inherit: true, bypassRls: true } }));
    const { options: opts, asked } = options();
    const error = await failure(runProvisioning(client, 'provision', opts));
    expect(error).toBeInstanceOf(RolePolicyRefused);
    expect((error as MigrationRefused).code).toBe('ROLE_POLICY');
    expect(error.message).toContain('--repair-attributes');
    expect(writes()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('PRV-07 with --repair-attributes the attributes are restated, the password is not touched and not asked for', async () => {
    const w = world({ role: { ...POLICY, inherit: true, bypassRls: true, canCreateRole: true } });
    const { client, writes, events } = standIn(w);
    const { options: opts, asked } = options({ repairAttributes: true });
    expect(await runProvisioning(client, 'provision', opts)).toBe('repaired');
    expect(writes()).toEqual([`ALTER ROLE lsc_app ${ATTRIBUTE_CLAUSE}`]);
    expect(writes()[0]).not.toContain('PASSWORD');
    expect(asked).toEqual([]);
    expect(events).toEqual(['catalog', 'write', 'catalog', 'commit']);
  });

  it('PRV-08 INHERIT alone is repaired the same way', async () => {
    const { client, writes } = standIn(world({ role: { ...POLICY, inherit: true } }));
    expect(await runProvisioning(client, 'provision', options({ repairAttributes: true }).options)).toBe('repaired');
    expect(writes()).toHaveLength(1);
  });

  it('PRV-09 a membership in either direction is refused as a whole, with or without --repair-attributes, and nothing is written', async () => {
    for (const memberships of [[{ role: 'other', member: 'lsc_app' }], [{ role: 'lsc_app', member: 'other' }]]) {
      for (const repairAttributes of [false, true]) {
        const { client, writes, log } = standIn(world({ memberships }));
        const { options: opts, asked } = options({ repairAttributes });
        const error = await failure(runProvisioning(client, 'provision', opts));
        expect(error).toBeInstanceOf(RolePolicyRefused);
        expect(writes()).toEqual([]);
        expect(asked).toEqual([]);
        expect(log).toContain('ROLLBACK');
      }
    }
  });

  it('PRV-10 a wrong attribute together with a membership is not repaired in part', async () => {
    const { client, writes } = standIn(world({ role: { ...POLICY, inherit: true }, memberships: [{ role: 'other', member: 'lsc_app' }] }));
    const error = await failure(runProvisioning(client, 'provision', options({ repairAttributes: true }).options));
    expect(error).toBeInstanceOf(RolePolicyRefused);
    expect(writes()).toEqual([]);
  });

  it('PRV-11 a catalog that cannot be read is refused, never repaired and never created over', async () => {
    const { client, writes } = standIn(world({ catalogFails: true }));
    const { options: opts, asked } = options({ repairAttributes: true });
    const error = await failure(runProvisioning(client, 'provision', opts));
    expect(error).toBeInstanceOf(RolePolicyRefused);
    expect((error as RolePolicyRefused).role.status).toBe('unassessable');
    expect(writes()).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('PRV-12 a connection that is not a superuser is refused before the role is read', async () => {
    const { client, events } = standIn(world({ superuser: false }));
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect(error).toBeInstanceOf(MigrationRefused);
    expect((error as MigrationRefused).code).toBe('NOT_SUPERUSER');
    expect(events).toEqual([]);
  });

  it('PRV-13 a standby, and a session_replication_role other than origin, are refused before the role is read', async () => {
    for (const [over, code] of [
      [{ inRecovery: true }, 'STANDBY'],
      [{ replicationRole: 'replica' }, 'REPLICATION_ROLE'],
    ] as const) {
      const { client, events } = standIn(world(over));
      const error = await failure(runProvisioning(client, 'provision', options().options));
      expect((error as MigrationRefused).code).toBe(code);
      expect(events).toEqual([]);
    }
  });

  it('PRV-14 the provisioning lock is taken first, and a lock that is held ends the run before anything else is read', async () => {
    const { client, log } = standIn(world({ lockFree: false }));
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect((error as MigrationRefused).code).toBe('LOCKED');
    expect(log).toEqual(['BEGIN', 'SET LOCAL search_path = pg_catalog, pg_temp', expect.stringContaining('pg_try_advisory_xact_lock'), 'ROLLBACK']);
  });

  it('PRV-15 a lock that is no longer held before COMMIT ends the run with no COMMIT', async () => {
    const { client, log } = standIn(world({ role: null, lockStillHeld: false }));
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect((error as MigrationRefused).code).toBe('LOCKED');
    expect(log).not.toContain('COMMIT');
    expect(log).toContain('ROLLBACK');
  });
});

describe('the iterations of the server', () => {
  it('PRV-16 a setting that is not the configuration of the server is refused before the password is asked for and before any write', async () => {
    for (const source of ['session', 'client', 'database', 'user', 'database user', 'global', 'override', 'environment variable']) {
      const { client, writes } = standIn(world({ role: null, setting: { setting: '4096', source, context: 'user' } }));
      const { options: opts, asked } = options();
      const error = await failure(runProvisioning(client, 'provision', opts));
      expect((error as MigrationRefused).code, source).toBe('SCRAM_SETTING');
      expect(asked).toEqual([]);
      expect(writes()).toEqual([]);
    }
  });

  it('PRV-17 more than 100,000 iterations is refused, and 100,000 is accepted; the number is never lowered', async () => {
    const over = standIn(world({ role: null, setting: { setting: '100001', source: 'configuration file', context: 'user' } }));
    expect(((await failure(runProvisioning(over.client, 'provision', options().options))) as MigrationRefused).code).toBe('SCRAM_SETTING');
    expect(over.writes()).toEqual([]);

    const exact = standIn(world({ role: null, setting: { setting: '100000', source: 'command line', context: 'user' } }));
    await runProvisioning(exact.client, 'provision', options().options);
    expect(exact.writes()[0]).toContain("PASSWORD 'SCRAM-SHA-256$100000:");
  });

  it('PRV-18 a setting that is not a positive whole number is refused', async () => {
    for (const setting of ['0', '-1', 'abc', '', '4096.5']) {
      const { client, writes } = standIn(world({ role: null, setting: { setting, source: 'default', context: 'user' } }));
      expect(((await failure(runProvisioning(client, 'provision', options().options))) as MigrationRefused).code, setting).toBe('SCRAM_SETTING');
      expect(writes()).toEqual([]);
    }
  });
});

describe('what is written, and what is said', () => {
  it('PRV-19 a role that is created and leaves a membership behind (the automatic grant) is rolled back, not committed', async () => {
    const w = world({ role: null, createLeaves: { role: 'lsc_app', member: 'creator' } });
    const { client, log } = standIn(w);
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect(error).toBeInstanceOf(MigrationFailed);
    expect(error.message).toContain('did not leave lsc_app as the policy requires');
    expect(log).toContain('ROLLBACK');
    expect(log).not.toContain('COMMIT');
  });

  it('PRV-20 an error of the server in a write is reported without a cause and without anything that looks like a verifier', async () => {
    const verifier = 'SCRAM-SHA-256$4096:c2FsdHNhbHRzYWx0c2FsdA==$c3RvcmVk:c2VydmVy';
    const w = world({ role: null, writeError: Object.assign(new Error(`bad statement ${verifier} here`), { code: '42501' }) });
    const { client } = standIn(w);
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect(error).toBeInstanceOf(MigrationFailed);
    expect(error.message).not.toMatch(VERIFIER_PATTERN);
    expect(error.message).toContain('[verifier]');
    expect(error.cause).toBeUndefined();
  });

  it('PRV-21 neither the password nor a verifier is in any message, log line or error, in any branch', async () => {
    const seen: string[] = [];
    const cases: Array<{ w: World; action: 'provision' | 'reset'; repair?: boolean; password?: string }> = [
      { w: world({ role: null }), action: 'provision' },
      { w: world(), action: 'provision' },
      { w: world({ role: { ...POLICY, inherit: true } }), action: 'provision', repair: true },
      { w: world({ role: { ...POLICY, inherit: true } }), action: 'provision' },
      { w: world(), action: 'reset' },
      { w: world({ role: null }), action: 'reset' },
      { w: world({ role: null, setting: { setting: '4096', source: 'session', context: 'user' } }), action: 'provision' },
      { w: world({ role: null }), action: 'provision', password: `${PASSWORD} with a space` },
    ];
    const statements: string[] = [];
    for (const c of cases) {
      const { client, log } = standIn(c.w);
      const { options: opts, messages } = options({ getPassword: () => c.password ?? PASSWORD, ...(c.repair ? { repairAttributes: true } : {}) });
      try {
        await runProvisioning(client, c.action, opts);
      } catch (err) {
        seen.push((err as Error).message, JSON.stringify(err, Object.getOwnPropertyNames(err)));
      }
      seen.push(...messages);
      statements.push(...log);
    }
    for (const text of seen) {
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toMatch(VERIFIER_PATTERN);
    }
    // The statements sent carry a verifier where a password goes, and the plaintext never.
    for (const text of statements) expect(text).not.toContain(PASSWORD);
    expect(statements.some((text) => VERIFIER_PATTERN.test(text))).toBe(true);
  });

  it('PRV-22 the clause is the policy: LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT', () => {
    expect(ATTRIBUTE_CLAUSE).toBe('LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT');
  });

  it('PRV-23 a COMMIT with no answer is OUTCOME_UNKNOWN, with no rollback after it and no retry', async () => {
    const { client, log } = standIn(world({ role: null, commitError: new Error('connection terminated') }));
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect(error).toBeInstanceOf(OutcomeUnknown);
    expect(error.message).toContain('Check the role with db:migrate:status');
    expect(log.filter((text) => text === 'COMMIT')).toHaveLength(1);
    expect(log).not.toContain('ROLLBACK');
  });

  it('PRV-24 a COMMIT that the server refuses is a failure, not an unknown outcome', async () => {
    const refusal = new pg.DatabaseError('could not serialize', 10, 'error');
    refusal.severity = 'ERROR';
    const { client } = standIn(world({ role: null, commitError: refusal }));
    expect(await failure(runProvisioning(client, 'provision', options().options))).toBeInstanceOf(MigrationFailed);
  });
});

describe('reset of the password', () => {
  it('PRV-25 sets only the password of a role that meets the policy, after reading it; attributes are not restated', async () => {
    const { client, writes, events } = standIn(world());
    const order: string[] = [];
    const opts: ProvisionOptions = {
      getPassword: () => {
        order.push(events.join(','));
        return PASSWORD;
      },
    };
    expect(await runProvisioning(client, 'reset', opts)).toBe('password_reset');
    expect(order).toEqual(['catalog,setting']);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatch(/^ALTER ROLE lsc_app PASSWORD 'SCRAM-SHA-256\$4096:/);
    for (const keyword of ['LOGIN', 'SUPERUSER', 'INHERIT', 'CREATEROLE', 'BYPASSRLS']) expect(writes()[0]).not.toContain(keyword);
    expect(events).toEqual(['catalog', 'setting', 'write', 'catalog', 'commit']);
  });

  it('PRV-26 does nothing, and asks for no password, when the role is missing or does not meet the policy', async () => {
    const states = [world({ role: null }), world({ role: { ...POLICY, inherit: true } }), world({ memberships: [{ role: 'other', member: 'lsc_app' }] }), world({ catalogFails: true })];
    for (const w of states) {
      const { client, writes, log } = standIn(w);
      const { options: opts, asked } = options({ repairAttributes: true });
      const error = await failure(runProvisioning(client, 'reset', opts));
      expect(error).toBeInstanceOf(RolePolicyRefused);
      expect(error.message).toContain('the password is not reset');
      expect(writes()).toEqual([]);
      expect(asked).toEqual([]);
      expect(log).toContain('ROLLBACK');
    }
  });

  it('PRV-27 uses the same refusals for the server setting, and a missing or bad password writes nothing', async () => {
    const session = standIn(world({ setting: { setting: '4096', source: 'session', context: 'user' } }));
    expect(((await failure(runProvisioning(session.client, 'reset', options().options))) as MigrationRefused).code).toBe('SCRAM_SETTING');
    const none = standIn(world());
    expect(await failure(runProvisioning(none.client, 'reset', { getPassword: () => undefined }))).toBeInstanceOf(MigrationFailed);
    const bad = standIn(world());
    expect(await failure(runProvisioning(bad.client, 'reset', { getPassword: () => 'short' }))).toBeInstanceOf(MigrationFailed);
    expect([session.writes(), none.writes(), bad.writes()]).toEqual([[], [], []]);
  });
});

describe('the decisions on a result', () => {
  const result = (over: Partial<Role> | null, memberships: Array<{ role: string; member: string }> = []): RolePolicyResult =>
    evaluateRolePolicy({
      role: over === null ? null : { name: 'lsc_app', ...POLICY, ...over },
      memberships: memberships.map((m) => ({ ...m, grantor: 'postgres', adminOption: true, inheritOption: false, setOption: false })),
    });

  it('PRV-28 isRoleMissingOnly is true for a missing role and for nothing else', () => {
    expect(isRoleMissingOnly(result(null))).toBe(true);
    expect(isRoleMissingOnly(result({}))).toBe(false);
    expect(isRoleMissingOnly(result({ inherit: true }))).toBe(false);
    expect(isRoleMissingOnly(evaluateRolePolicy({}))).toBe(false);
  });

  it('PRV-29 isRepairable is true only when every problem is ATTRIBUTE_WRONG or INHERIT, from the exact counts', () => {
    expect(isRepairable(result({ inherit: true }))).toBe(true);
    expect(isRepairable(result({ canLogin: false, isSuperuser: true, inherit: true }))).toBe(true);
    expect(isRepairable(result({}))).toBe(false); // compliant: nothing to repair
    expect(isRepairable(result(null))).toBe(false);
    expect(isRepairable(result({ inherit: true }, [{ role: 'other', member: 'lsc_app' }]))).toBe(false);
    expect(isRepairable(result({}, [{ role: 'lsc_app', member: 'other' }]))).toBe(false);
    expect(isRepairable(evaluateRolePolicy({}))).toBe(false); // unassessable
    // A list cut short is not repairable: the counts say there is more than the list shows.
    const many = Array.from({ length: 80 }, (_, i) => ({ role: `g${i}`, member: 'lsc_app' }));
    const cut = result({ inherit: true }, many);
    expect(cut.summary.omitted).toBeGreaterThan(0);
    expect(isRepairable(cut)).toBe(false);
  });

  it('PRV-30 the URL of provisioning is the same server, login and options on the maintenance database, and a bad URL is not echoed', () => {
    expect(maintenanceUrl('postgres://admin:secret@db.example:6543/app_db?sslmode=require')).toBe('postgres://admin:secret@db.example:6543/postgres?sslmode=require');
    let message = '';
    try {
      maintenanceUrl('not a url with secret-token');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('not a valid URL');
    expect(message).not.toContain('secret-token');
  });
});

describe('what is said, and what happens at the edges (R4)', () => {
  const VERIFIER_A = 'SCRAM-SHA-256$4096:c2FsdHNhbHRzYWx0c2FsdA==$c3Rv+cmVk/c3RvcmVkc3RvcmVkc3RvcmU=:c2Vy+dmVy/c2VydmVyc2VydmVyc2VydmU=';
  const VERIFIER_B = 'SCRAM-SHA-256$100000:YWJjZGVmZ2hpamtsbW5vcA==$QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=:YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=';

  it('PRV-31 every verifier in the text of a server error is taken out, whole, and the rest of the text is kept', async () => {
    const w = world({ role: null, writeError: Object.assign(new Error(`a ${VERIFIER_A} b ${VERIFIER_B} c`), { code: '42501' }) });
    const { client } = standIn(w);
    const error = await failure(runProvisioning(client, 'provision', options().options));
    expect(error.message).toBe('creating the role failed; nothing was committed: a [verifier] b [verifier] c');
  });

  it('PRV-32 what failed is said in the words of the step: creating the role, restating the attributes, setting the password', async () => {
    const boom = Object.assign(new Error('boom'), { code: '42501' });
    const create = standIn(world({ role: null, writeError: boom }));
    expect((await failure(runProvisioning(create.client, 'provision', options().options))).message).toBe('creating the role failed; nothing was committed: boom');
    const repair = standIn(world({ role: { ...POLICY, inherit: true }, writeError: boom }));
    expect((await failure(runProvisioning(repair.client, 'provision', options({ repairAttributes: true }).options))).message).toBe('restating the attributes failed; nothing was committed: boom');
    const reset = standIn(world({ writeError: boom }));
    expect((await failure(runProvisioning(reset.client, 'reset', options().options))).message).toBe('setting the password failed; nothing was committed: boom');
  });

  it('PRV-33 the refusals say why: without the option, and not even with it', async () => {
    const withoutOption = standIn(world({ role: { ...POLICY, inherit: true } }));
    expect((await failure(runProvisioning(withoutOption.client, 'provision', options().options))).message).toContain('the attributes are not restated without --repair-attributes: lsc_app does not meet the role policy');
    const withMembership = standIn(world({ memberships: [{ role: 'other', member: 'lsc_app' }] }));
    expect((await failure(runProvisioning(withMembership.client, 'provision', options({ repairAttributes: true }).options))).message).toContain(
      'nothing is changed, not even with --repair-attributes (a membership is never removed here, and an incomplete catalog is not repaired): lsc_app does not meet the role policy',
    );
  });

  it('PRV-34 a session that cannot be read is refused: no row at all is a standby that cannot be told, a role that is not a superuser or not known is NOT_SUPERUSER', async () => {
    const none = standIn(world({ sessionRows: [] }));
    const refusedNone = await failure(runProvisioning(none.client, 'provision', options().options));
    expect(refusedNone).toMatchObject({ code: 'STANDBY' });
    expect(refusedNone.message).toContain('whether the server is in recovery could not be read');
    for (const row of [{ in_recovery: false, replication_role: 'origin', superuser: null }, { in_recovery: false, replication_role: 'origin' }, { in_recovery: false, replication_role: 'origin', superuser: false }]) {
      const { client, events } = standIn(world({ sessionRows: [row] }));
      const refused = await failure(runProvisioning(client, 'provision', options().options));
      expect(refused).toMatchObject({ code: 'NOT_SUPERUSER' });
      expect(refused.message).toContain('provisioning needs a superuser; this connection is not one (ADR-018 D3)');
      expect(events).toEqual([]);
    }
  });

  it('PRV-35 a lock that gives no answer is a lock that is not held, before the work and before COMMIT', async () => {
    const before = standIn(world({ lockRows: [] }));
    const refused = await failure(runProvisioning(before.client, 'provision', options().options));
    expect(refused).toMatchObject({ code: 'LOCKED' });
    expect(refused.message).toContain('another session holds the provisioning lock of this server');
    const after = standIn(world({ role: null, heldRows: [] }));
    const lost = await failure(runProvisioning(after.client, 'provision', options().options));
    expect(lost).toMatchObject({ code: 'LOCKED' });
    expect(lost.message).toContain('this session no longer holds the provisioning lock; nothing was committed');
    expect(after.log).not.toContain('COMMIT');
  });

  it('PRV-36 the setting of the iterations: no row, two rows, or a read that fails are refused before the password is asked for', async () => {
    for (const settingRows of [[], [{ setting: '4096', source: 'default', context: 'user' }, { setting: '4096', source: 'default', context: 'user' }]]) {
      const { client, writes } = standIn(world({ role: null, settingRows }));
      const { options: opts, asked } = options();
      expect(await failure(runProvisioning(client, 'provision', opts))).toMatchObject({ code: 'SCRAM_SETTING' });
      expect(asked).toEqual([]);
      expect(writes()).toEqual([]);
    }
    const failing = standIn(world({ role: null, settingError: new Error('boom') }));
    const { options: opts, asked } = options();
    const error = await failure(runProvisioning(failing.client, 'provision', opts));
    expect(error).toBeInstanceOf(MigrationFailed);
    expect(error.message).toBe('scram_iterations could not be read from the server; nothing was committed: boom');
    expect(asked).toEqual([]);
  });

  it('PRV-37 an empty password is the same as none: it says what to set, for the creation and for the reset, and writes nothing', async () => {
    for (const [action, w, why] of [
      ['provision', world({ role: null }), 'create the role'],
      ['reset', world(), 'reset the password'],
    ] as const) {
      const { client, writes } = standIn(w);
      const error = await failure(runProvisioning(client, action, { getPassword: () => '' }));
      expect(error).toBeInstanceOf(MigrationFailed);
      expect(error.message).toBe(`APP_DB_PASSWORD must be set to ${why} (see .env.example); nothing was committed`);
      expect(writes()).toEqual([]);
    }
  });

  it('PRV-38 the end of the run: a COMMIT that is refused, answered with another command, or answered by nothing readable', async () => {
    const refusal = new pg.DatabaseError('could not serialize', 10, 'error');
    refusal.severity = 'ERROR';
    const refused = await failure(runProvisioning(standIn(world({ role: null, commitError: refusal })).client, 'provision', options().options));
    expect(refused.message).toBe('the server refused COMMIT; nothing was committed: could not serialize');

    const other = standIn(world({ role: null, commitReply: { rows: [], command: 'ROLLBACK' } }));
    const answered = await failure(runProvisioning(other.client, 'provision', options().options));
    expect(answered).toBeInstanceOf(MigrationFailed);
    expect(answered.message).toBe('the server answered COMMIT with ROLLBACK; nothing was committed');

    const silent = await failure(runProvisioning(standIn(world({ role: null, commitRejection: { value: 'a string, not an Error' } })).client, 'provision', options().options));
    expect(silent).toBeInstanceOf(OutcomeUnknown);
    expect(silent.message).toContain('(the connection ended)');
    const lost = await failure(runProvisioning(standIn(world({ role: null, commitError: new Error('connection terminated') })).client, 'provision', options().options));
    expect(lost.message).toContain('(connection terminated)');
  });

  it('PRV-39 an error that nobody expected: before COMMIT it is a failure and a rollback; after COMMIT was sent it is an unknown outcome and no rollback', async () => {
    const before = standIn(world({ role: null, throwOn: (text) => (text.startsWith('SET LOCAL') ? new Error('boom') : undefined) }));
    const failed = await failure(runProvisioning(before.client, 'provision', options().options));
    expect(failed).toBeInstanceOf(MigrationFailed);
    expect(failed.message).toBe('provisioning failed before COMMIT was sent; nothing was committed: boom');
    expect(before.log).toContain('ROLLBACK');

    const reply = {
      rows: [],
      get command(): string {
        throw new Error('weird');
      },
    };
    const after = standIn(world({ role: null, commitReply: reply }));
    const unknown = await failure(runProvisioning(after.client, 'provision', options().options));
    expect(unknown).toBeInstanceOf(OutcomeUnknown);
    expect(unknown.message).toContain('an unexpected error after COMMIT was sent: weird');
    expect(unknown.message).toContain('Check the role with db:migrate:status.');
    expect(after.log).not.toContain('ROLLBACK');
  });

  it('PRV-40 the target is logged as the migration run logs it, a missing logger is no problem, and a logger that throws changes nothing', async () => {
    const logged = options();
    await runProvisioning(standIn(world()).client, 'provision', logged.options);
    expect(logged.messages).toEqual(['target 127.0.0.1:5432 database postgres (oid 5) system identifier 7000000000000000001']);
    expect(await runProvisioning(standIn(world()).client, 'provision', { getPassword: () => PASSWORD })).toBe('unchanged');
    const throwing = { getPassword: () => PASSWORD, log: () => { throw new Error('the logger failed'); } };
    expect(await runProvisioning(standIn(world({ role: null })).client, 'provision', throwing)).toBe('created');
  });
});

describe('the words of the checks of the password and of the session (R4, second round)', () => {
  it('PRV-41 a password that cannot be used says so, in the words of the rule and not of the program, and nothing is written', async () => {
    for (const bad of ['short', 'has a space inside!', 'caf\u00e9-caf\u00e9-caf\u00e9-']) {
      const { client, writes } = standIn(world({ role: null }));
      const error = await failure(runProvisioning(client, 'provision', { getPassword: () => bad }));
      expect(error).toBeInstanceOf(MigrationFailed);
      expect(error.message).toBe('APP_DB_PASSWORD is not usable: the password must be at least 12 characters, all of them printable ASCII from "!" to "~" (no space); nothing was committed');
      expect(writes()).toEqual([]);
    }
  });

  it('PRV-42 a standby is said to be one, and a session that says nothing is said to be unreadable', async () => {
    const standby = await failure(runProvisioning(standIn(world({ inRecovery: true })).client, 'provision', options().options));
    expect(standby).toMatchObject({ code: 'STANDBY' });
    expect(standby.message).toContain('the server is in recovery (a standby)');
    const silent = await failure(runProvisioning(standIn(world({ sessionRows: [{ in_recovery: undefined, replication_role: 'origin', superuser: true }] })).client, 'provision', options().options));
    expect(silent.message).toContain('whether the server is in recovery could not be read');
  });

  it('PRV-43 a COMMIT that fails with nothing to say (null, undefined) is an unknown outcome that says the connection ended', async () => {
    for (const value of [undefined, null]) {
      const error = await failure(runProvisioning(standIn(world({ role: null, commitRejection: { value } })).client, 'provision', options().options));
      expect(error).toBeInstanceOf(OutcomeUnknown);
      expect(error.message).toContain('(the connection ended)');
    }
  });
});
