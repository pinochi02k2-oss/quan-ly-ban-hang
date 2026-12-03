/**
 * The reader of the role catalog (ADR-018 D3, Proposed; S4.2A), against a fake client. No database: the client
 * answers from a script and records every statement it is sent. What a real server answers, and what a role other
 * than the superuser sees, is tested against a disposable PostgreSQL in apps/api/test/role-catalog.harness.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { factsFromCatalogRows, inspectRoleCatalog, ROLE_CATALOG_SAVEPOINT, ROLE_CATALOG_SQL, type CatalogClient } from './role-catalog.ts';

// --- a fake client -----------------------------------------------------------------------------------------------

type Reply = { rows: unknown[] } | { throws: unknown };
interface Script {
  savepoint?: Reply;
  select?: Reply;
  rollback?: Reply;
  release?: Reply;
}
interface Call {
  text: string;
  values: unknown[] | undefined;
}

function fakeClient(script: Script) {
  const calls: Call[] = [];
  const answer = (reply: Reply | undefined) => {
    if (reply !== undefined && 'throws' in reply) return Promise.reject(reply.throws as Error);
    return Promise.resolve(reply ?? { rows: [] });
  };
  const client: CatalogClient = {
    query(text, values) {
      calls.push({ text, values });
      if (text === ROLE_CATALOG_SQL) return answer(script.select);
      if (text.startsWith('SAVEPOINT ')) return answer(script.savepoint);
      if (text.startsWith('ROLLBACK TO SAVEPOINT ')) return answer(script.rollback);
      if (text.startsWith('RELEASE SAVEPOINT ')) return answer(script.release);
      return Promise.reject(new Error(`a statement that the reader must not send: ${text.slice(0, 40)}`));
    },
  };
  /** The kind of each statement, in order. */
  const kinds = () => calls.map((c) => (c.text === ROLE_CATALOG_SQL ? 'SELECT' : c.text.split(' ').slice(0, c.text.startsWith('ROLLBACK') ? 3 : 1).join(' ')));
  return { client, calls, kinds };
}

const sqlError = (code: string, message = 'a message of the server that may hold a value') => Object.assign(new Error(message), { code });

// --- rows as the query answers them ------------------------------------------------------------------------------

const GOOD_ROLE = {
  name: 'lsc_app',
  canLogin: true,
  isSuperuser: false,
  bypassRls: false,
  canCreateDb: false,
  canCreateRole: false,
  replication: false,
  inherit: false,
};

let nextOid = 16400;
const membership = (overrides: Record<string, unknown> = {}) => ({
  role: 'pg_monitor',
  roleOid: '3373',
  member: 'lsc_app',
  memberOid: '16390',
  grantor: 'postgres',
  grantorOid: '10',
  adminOption: false,
  inheritOption: false,
  setOption: false,
  ...overrides,
});
/** A row where another role is a member of the policy role. */
const hasMember = (name: string, overrides: Record<string, unknown> = {}) =>
  membership({ role: 'lsc_app', roleOid: '16390', member: name, memberOid: String(nextOid++), ...overrides });

const outer = (overrides: Record<string, unknown> = {}) => ({ server_version_num: '160016', role: GOOD_ROLE, memberships: [], ...overrides });
const rowsOf = (overrides: Record<string, unknown> = {}) => ({ rows: [outer(overrides)] });

const run = (script: Script) => {
  const fake = fakeClient(script);
  return inspectRoleCatalog(fake.client).then((result) => ({ result, ...fake }));
};

const codes = (problems: readonly { code: string }[]) => problems.map((p) => p.code);

// --- what a good read looks like ---------------------------------------------------------------------------------

describe('a read that works', () => {
  it('CT-01 the role as the policy wants it and no membership: compliant; SAVEPOINT, the one SELECT with the role as $1, RELEASE', async () => {
    const { result, calls, kinds } = await run({ select: rowsOf() });
    expect(result.status).toBe('compliant');
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'RELEASE']);
    expect(calls[0]?.text).toBe(`SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
    expect(calls[1]?.values).toEqual(['lsc_app']);
    expect(calls[2]?.text).toBe(`RELEASE SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
  });

  it('CT-02 a read that worked and found no role is ROLE_MISSING, and nothing else', async () => {
    const { result, kinds } = await run({ select: rowsOf({ role: null }) });
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['ROLE_MISSING']);
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'RELEASE']);
  });

  it.each([
    ['canLogin', 'LOGIN', false],
    ['isSuperuser', 'SUPERUSER', true],
    ['bypassRls', 'BYPASSRLS', true],
    ['canCreateDb', 'CREATEDB', true],
    ['canCreateRole', 'CREATEROLE', true],
    ['replication', 'REPLICATION', true],
  ] as const)('CT-03 %s read wrong: ATTRIBUTE_WRONG for %s', async (key, attribute, value) => {
    const { result } = await run({ select: rowsOf({ role: { ...GOOD_ROLE, [key]: value } }) });
    expect(codes(result.problems)).toEqual(['ATTRIBUTE_WRONG']);
    expect(result.problems[0]?.attribute).toBe(attribute);
  });

  it('CT-04 INHERIT read: INHERIT', async () => {
    const { result } = await run({ select: rowsOf({ role: { ...GOOD_ROLE, inherit: true } }) });
    expect(codes(result.problems)).toEqual(['INHERIT']);
  });

  it('CT-05 both directions are carried: MEMBER_OF and HAS_MEMBERS, with the options of each row', async () => {
    const memberships = [membership({ adminOption: true }), hasMember('ops', { inheritOption: true, setOption: true })];
    const { result } = await run({ select: rowsOf({ memberships }) });
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['MEMBER_OF', 'HAS_MEMBERS']);
    expect(result.problems[0]?.membership).toMatchObject({ role: 'pg_monitor', member: 'lsc_app', adminOption: true, inheritOption: false, setOption: false });
    expect(result.problems[1]?.membership).toMatchObject({ role: 'lsc_app', member: 'ops', adminOption: false, inheritOption: true, setOption: true });
  });

  it('CT-06 every combination of ADMIN, INHERIT and SET, in both directions, is a violation that keeps the options', async () => {
    let seen = 0;
    for (const adminOption of [true, false]) {
      for (const inheritOption of [true, false]) {
        for (const setOption of [true, false]) {
          for (const entry of [membership({ adminOption, inheritOption, setOption }), hasMember('ops', { adminOption, inheritOption, setOption })]) {
            const { result } = await run({ select: rowsOf({ memberships: [entry] }) });
            expect(result.status).toBe('violations');
            expect(result.problems[0]?.membership).toMatchObject({ adminOption, inheritOption, setOption });
            seen += 1;
          }
        }
      }
    }
    expect(seen).toBe(16);
  });

  it('CT-07 the grant that PostgreSQL 16 makes to a non-superuser creator is read, and rejected, with its shape', async () => {
    const automatic = hasMember('provisioner', { grantor: 'postgres', grantorOid: '10', adminOption: true, inheritOption: false, setOption: false });
    const { result } = await run({ select: rowsOf({ memberships: [automatic] }) });
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['HAS_MEMBERS']);
    expect(result.problems[0]?.membership?.automaticGrantShape).toBe(true);
  });

  it('CT-08 more than 1000 memberships are all read: 1500 rows, 1500 in the count, none dropped', async () => {
    const memberships = Array.from({ length: 1500 }, (_, i) => hasMember(`m${String(i).padStart(4, '0')}`));
    const { result } = await run({ select: rowsOf({ memberships }) });
    expect(result.status).toBe('violations');
    expect(result.summary).toMatchObject({ hasMembers: 1500, problems: 1500 });
  });

  it('CT-09 a field that the query was not asked for, a password say, is not carried into the result', async () => {
    const marker = 'marker-5d21aa';
    const select = rowsOf({ role: { ...GOOD_ROLE, rolpassword: marker }, memberships: [hasMember('ops', { password: marker })], extra: marker });
    const { result } = await run({ select });
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('CT-10 two reads on one client are two sets of three statements; nothing is kept between them', async () => {
    const fake = fakeClient({ select: rowsOf() });
    await inspectRoleCatalog(fake.client);
    await inspectRoleCatalog(fake.client);
    expect(fake.kinds()).toEqual(['SAVEPOINT', 'SELECT', 'RELEASE', 'SAVEPOINT', 'SELECT', 'RELEASE']);
  });
});

// --- what is refused ---------------------------------------------------------------------------------------------

/** Never compliant, never "role missing": the read cannot be assessed. */
const unassessable = (result: { status: string; problems: readonly { code: string }[] }) => {
  expect(result.status).toBe('unassessable');
  expect(codes(result.problems).every((code) => code === 'CATALOG_INCOMPLETE')).toBe(true);
};

describe('PostgreSQL before 16', () => {
  it.each(['150014', '140012', '90600', '0', '159999'])('CT-11 server_version_num %s: not assessable, even when the data looks perfect', async (version) => {
    const { result } = await run({ select: rowsOf({ server_version_num: version }) });
    unassessable(result);
    expect(result.problems[0]?.detail).toContain('older than PostgreSQL 16');
  });

  it('CT-12 version 160000 is the first that is accepted', async () => {
    const { result } = await run({ select: rowsOf({ server_version_num: '160000' }) });
    expect(result.status).toBe('compliant');
  });

  it.each([undefined, null, 160016, '16.16', '', 'x', ' 160016'])('CT-13 a version that is not a plain number string (%j): not assessable', async (version) => {
    const { result } = await run({ select: rowsOf({ server_version_num: version }) });
    unassessable(result);
  });

  it.each(['adminOption', 'inheritOption', 'setOption'])('CT-14 on 16 or later, %s null or not there is not assessable, and no default is made up', async (key) => {
    for (const value of [null, undefined, 'true', 1]) {
      const entry = { ...membership(), [key]: value };
      if (value === undefined) delete (entry as Record<string, unknown>)[key];
      const { result } = await run({ select: rowsOf({ memberships: [entry] }) });
      unassessable(result);
    }
  });
});

describe('an answer that is not one good row', () => {
  it.each([
    ['no rows', { rows: [] }],
    ['two rows', { rows: [outer(), outer()] }],
    ['rows not a list', { rows: 'x' }],
    ['rows missing', {} as unknown],
    ['a row that is a string', { rows: ['x'] }],
    ['a row that is null', { rows: [null] }],
    ['a row that is a list', { rows: [[]] }],
  ])('CT-15 %s: not assessable', async (_label, select) => {
    const { result } = await run({ select: select as Reply });
    unassessable(result);
  });

  it('CT-16 an answer that is not an object at all: not assessable, and nothing thrown', async () => {
    for (const select of [undefined, null, 'x', 5] as const) {
      const fake = fakeClient({});
      const client: CatalogClient = {
        query: (text, values) => (text === ROLE_CATALOG_SQL ? (Promise.resolve(select) as never) : fake.client.query(text, values)),
      };
      unassessable(await inspectRoleCatalog(client));
    }
  });

  it('CT-17 role null with memberships: not assessable (the policy refuses what contradicts itself)', async () => {
    const { result } = await run({ select: rowsOf({ role: null, memberships: [hasMember('ops')] }) });
    unassessable(result);
  });

  it('CT-18 a role that is not an object, and memberships that are not a list', async () => {
    for (const overrides of [{ role: 'lsc_app' }, { role: [] }, { role: 1 }, { role: undefined }, { memberships: null }, { memberships: {} }, { memberships: 'x' }, { memberships: undefined }]) {
      const { result } = await run({ select: rowsOf(overrides) });
      unassessable(result);
    }
  });

  it('CT-19 a membership that is not an object', async () => {
    for (const entry of ['x', null, 5, [], undefined]) {
      const { result } = await run({ select: rowsOf({ memberships: [entry] }) });
      unassessable(result);
    }
  });

  it.each(['role', 'member', 'grantor'])('CT-20 a join that did not find the %s: its name is null, empty or missing, and the row is not dropped', async (key) => {
    for (const value of [null, '', undefined, 5]) {
      const entry = { ...membership(), [key]: value };
      if (value === undefined) delete (entry as Record<string, unknown>)[key];
      const { result } = await run({ select: rowsOf({ memberships: [entry, hasMember('ops')] }) });
      unassessable(result);
    }
  });

  it.each(['roleOid', 'memberOid', 'grantorOid'])('CT-21 %s that is not a real oid is not assessable', async (key) => {
    for (const value of [null, '', '0', 'x', '-1', '1.5', 10, undefined]) {
      const entry = { ...membership(), [key]: value };
      if (value === undefined) delete (entry as Record<string, unknown>)[key];
      const { result } = await run({ select: rowsOf({ memberships: [entry] }) });
      unassessable(result);
    }
  });

  it('CT-22 rows about other roles, or about the role on both sides, are not assessable', async () => {
    unassessable((await run({ select: rowsOf({ memberships: [membership({ role: 'a', member: 'b' })] }) })).result);
    unassessable((await run({ select: rowsOf({ memberships: [membership({ role: 'lsc_app', member: 'lsc_app' })] }) })).result);
  });

  it('CT-23 data of another role in the place of the role is not assessable', async () => {
    const { result } = await run({ select: rowsOf({ role: { ...GOOD_ROLE, name: 'postgres' } }) });
    unassessable(result);
  });

  it('CT-24 factsFromCatalogRows says why, without a value from the data', () => {
    const marker = 'marker-9e0b13';
    const mapped = factsFromCatalogRows([outer({ memberships: [{ ...membership(), role: marker, member: null }] })]);
    expect(mapped.ok).toBe(false);
    expect(JSON.stringify(mapped)).not.toContain(marker);
  });
});

describe('a statement that fails, and the savepoint', () => {
  it.each([
    ['42501', 'permission denied'],
    ['42703', 'column does not exist'],
    ['25P02', 'the transaction is aborted'],
    ['57014', 'a timeout (statement_timeout)'],
    ['08006', 'the connection failed'],
    ['57P01', 'the server shut down'],
  ])('CT-25 the SELECT fails with %s (%s): not assessable, rolled back to the savepoint, released, the error text not kept', async (code, _what) => {
    const marker = 'marker-77c0ff';
    const { result, kinds } = await run({ select: { throws: sqlError(code, `${marker} postgres://user:${marker}@host/db`) } });
    unassessable(result);
    expect(result.problems[0]?.detail).toContain(`SQLSTATE ${code}`);
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK TO SAVEPOINT', 'RELEASE']);
  });

  it('CT-26 an error that has no SQLSTATE (a closed connection, a string, nothing) is the same: not assessable, rolled back', async () => {
    for (const thrown of [new Error('Connection terminated'), 'a string', undefined, null, { code: 42 }, { code: 'toolong' }]) {
      const { result, kinds } = await run({ select: { throws: thrown } });
      unassessable(result);
      expect(result.problems[0]?.detail).toContain('no SQLSTATE');
      expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK TO SAVEPOINT', 'RELEASE']);
    }
  });

  it('CT-27 the savepoint cannot be made: not assessable, and the SELECT is never sent, nor a rollback to a savepoint that does not exist', async () => {
    const { result, kinds } = await run({ savepoint: { throws: sqlError('25P02') }, select: rowsOf() });
    unassessable(result);
    expect(result.problems[0]?.detail).toContain('the savepoint could not be made');
    expect(kinds()).toEqual(['SAVEPOINT']);
  });

  it('CT-28 the rollback to the savepoint fails: not assessable, and nothing else is tried', async () => {
    const { result, kinds } = await run({ select: { throws: sqlError('42501') }, rollback: { throws: sqlError('08006') } });
    unassessable(result);
    expect(result.problems[0]?.detail).toContain('could not be rolled back');
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK TO SAVEPOINT']);
  });

  it('CT-29 the release fails after a failed SELECT: not assessable', async () => {
    const { result, kinds } = await run({ select: { throws: sqlError('42501') }, release: { throws: sqlError('08006') } });
    unassessable(result);
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'ROLLBACK TO SAVEPOINT', 'RELEASE']);
  });

  it('CT-30 the release fails after a good read: not assessable, whatever the data said', async () => {
    const { result } = await run({ select: rowsOf(), release: { throws: sqlError('08006') } });
    unassessable(result);
    expect(result.problems[0]?.detail).toContain('could not be released');
  });

  it('CT-31 an answer that cannot be mapped still releases the savepoint', async () => {
    const { result, kinds } = await run({ select: { rows: [] } });
    unassessable(result);
    expect(kinds()).toEqual(['SAVEPOINT', 'SELECT', 'RELEASE']);
  });

  it('CT-32 no statement of the reader ever begins, commits or rolls back the transaction of its caller', async () => {
    const scripts: Script[] = [
      { select: rowsOf() },
      { select: { throws: sqlError('42501') } },
      { savepoint: { throws: sqlError('25P02') } },
      { select: { throws: sqlError('42501') }, rollback: { throws: sqlError('08006') } },
      { select: rowsOf(), release: { throws: sqlError('08006') } },
    ];
    for (const script of scripts) {
      const { calls } = await run(script);
      for (const call of calls) expect(call.text, call.text).not.toMatch(/^\s*(BEGIN|START|COMMIT|END|ABORT|ROLLBACK(?!\s+TO\s+SAVEPOINT)|SET|RESET|DISCARD)\b/i);
    }
  });
});

describe('nothing escapes', () => {
  it('CT-33 a client that throws at once, that returns no promise, or whose answer throws when read: still a result, not assessable', async () => {
    const hostile: CatalogClient[] = [
      { query: () => { throw new Error('thrown at once'); } },
      { query: () => undefined as never },
      { query: () => ({ get rows(): never { throw new Error('rows throws'); } }) as never },
      { query: () => Promise.reject(Object.defineProperty({}, 'code', { get() { throw new Error('code throws'); } })) },
      { query: () => Promise.reject('a string') },
    ];
    for (const client of hostile) unassessable(await inspectRoleCatalog(client));
  });

  it('CT-34 a role read from a hostile row (getters, a prototype, a Proxy) is not assessable, and nothing is thrown', async () => {
    const withGetter = Object.defineProperty({ ...GOOD_ROLE, canLogin: undefined }, 'canLogin', { get() { throw new Error('getter'); }, enumerable: true });
    for (const role of [withGetter, Object.create(GOOD_ROLE) as unknown, new Proxy({}, { get: () => true })]) {
      unassessable((await run({ select: rowsOf({ role }) })).result);
    }
  });
});

describe('the statement itself', () => {
  const code = ROLE_CATALOG_SQL;

  it('CT-35 one statement, with the role as a parameter and not in the text', () => {
    expect(code).not.toContain(';');
    expect(code).toContain('$1');
    expect(code).not.toMatch(/lsc_app/i);
    expect(code.match(/\$\d+/g)).toEqual(['$1']);
  });

  it('CT-36 it reads neither pg_authid nor a password, and has no limit of any kind', () => {
    for (const forbidden of [/pg_authid/i, /rolpassword/i, /\bpassword\b/i, /\bLIMIT\b/i, /\bOFFSET\b/i, /\bFETCH\b/i, /\bTOP\b/i]) expect(code, String(forbidden)).not.toMatch(forbidden);
  });

  it('CT-37 it names no column of PostgreSQL 16 that an older server lacks: the options are read by key from to_jsonb(m)', () => {
    for (const column of ['admin_option', 'inherit_option', 'set_option']) {
      expect(code).toContain(`to_jsonb(m) -> '${column}'`);
      expect(code, `${column} as a column`).not.toMatch(new RegExp(`\\bm\\.${column}\\b`));
    }
  });

  it('CT-38 it can not drop a membership: every name is found by a LEFT JOIN, and no join of the memberships is an inner one', () => {
    expect(code.match(/\bLEFT JOIN\b/g)).toHaveLength(3);
    expect(code).not.toMatch(/\b(?<!LEFT )(INNER )?JOIN\b/);
    expect(code).toMatch(/WHERE m\.roleid = .* OR m\.member = /);
  });

  it('CT-39 every object it uses is schema-qualified with pg_catalog (the one exception is its own CTE, target)', () => {
    expect(code).not.toMatch(/\bFROM\s+(?!pg_catalog\.|target\b)\w+/i);
    expect(code).not.toMatch(/\bJOIN\s+(?!pg_catalog\.)\w+/i);
  });

  it('CT-40 the module sends only SAVEPOINT, RELEASE, ROLLBACK TO and the SELECT, and never writes or reads a password', () => {
    const source = readFileSync(fileURLToPath(new URL('./role-catalog.ts', import.meta.url)), 'utf8');
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const forbidden of [/pg_authid/i, /rolpassword/i, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/, /`\s*(BEGIN|COMMIT|ROLLBACK\b(?! TO))/, /process\./, /\bLIMIT\b/i]) {
      expect(stripped, String(forbidden)).not.toMatch(forbidden);
    }
    expect(stripped.match(/client\.query\(/g)?.length).toBe(5); // SAVEPOINT, the SELECT, ROLLBACK TO, RELEASE (twice: after a good read and after a failed one)
  });
});

describe('the statements and the words of the reader (R4)', () => {
  const VALID = { server_version_num: '160016', role: GOOD_ROLE, memberships: [] as unknown[] };
  const MEMBERSHIP = { role: 'pg_read_all_data', roleOid: '10', member: 'lsc_app', memberOid: '11', grantor: 'postgres', grantorOid: '12', adminOption: false, inheritOption: false, setOption: false };
  const reasonOf = (rows: unknown) => {
    const mapped = factsFromCatalogRows(rows);
    return mapped.ok ? undefined : mapped.reason;
  };

  it('CT-41 the savepoint has the name lsc_role_catalog_read, in the four statements that use it', async () => {
    expect(ROLE_CATALOG_SAVEPOINT).toBe('lsc_role_catalog_read');
    const good = fakeClient({ select: { rows: [VALID] } });
    await inspectRoleCatalog(good.client);
    expect(good.calls.map((c) => c.text)).toEqual(['SAVEPOINT lsc_role_catalog_read', ROLE_CATALOG_SQL, 'RELEASE SAVEPOINT lsc_role_catalog_read']);
    const bad = fakeClient({ select: { throws: sqlError('42501') } });
    await inspectRoleCatalog(bad.client);
    expect(bad.calls.map((c) => c.text)).toEqual(['SAVEPOINT lsc_role_catalog_read', ROLE_CATALOG_SQL, 'ROLLBACK TO SAVEPOINT lsc_role_catalog_read', 'RELEASE SAVEPOINT lsc_role_catalog_read']);
  });

  it('CT-42 each answer that cannot be used is refused with its own reason, and ok is exactly false', () => {
    const cases: [unknown, string][] = [
      ['x', 'the answer of the catalog query is not a list of rows'],
      [undefined, 'the answer of the catalog query is not a list of rows'],
      [[], 'the catalog query answered 0 rows, not one'],
      [[VALID, VALID], 'the catalog query answered 2 rows, not one'],
      [['x'], 'the row of the catalog query is not an object'],
      [[[]], 'the row of the catalog query is not an object'],
      [[{ ...VALID, server_version_num: undefined }], 'the server did not say its version'],
      [[{ ...VALID, server_version_num: '160016x' }], 'the server did not say its version'],
      [[{ ...VALID, server_version_num: 160016 }], 'the server did not say its version'],
      [[{ ...VALID, server_version_num: '150004' }], 'the server is older than PostgreSQL 16, which does not record ADMIN, INHERIT and SET on a membership'],
      [[{ ...VALID, role: 'x' }], 'the role of the catalog query is not an object or null'],
      [[{ ...VALID, role: [] }], 'the role of the catalog query is not an object or null'],
      [[{ ...VALID, memberships: 'x' }], 'the memberships of the catalog query are not a list'],
      [[{ ...VALID, memberships: ['x'] }], 'membership 0 is not an object'],
      [[{ ...VALID, memberships: [MEMBERSHIP, []] }], 'membership 1 is not an object'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, roleOid: '0' }] }], 'membership 0 has no valid role oid, member oid or grantor oid'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, memberOid: 'abc' }] }], 'membership 0 has no valid role oid, member oid or grantor oid'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, grantorOid: 12 }] }], 'membership 0 has no valid role oid, member oid or grantor oid'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, role: '' }] }], 'membership 0 has a role, member or grantor that was not resolved'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, member: null }] }], 'membership 0 has a role, member or grantor that was not resolved'],
      [[{ ...VALID, memberships: [{ ...MEMBERSHIP, grantor: undefined }] }], 'membership 0 has a role, member or grantor that was not resolved'],
    ];
    for (const [rows, reason] of cases) {
      const mapped = factsFromCatalogRows(rows);
      expect(mapped.ok, String(reason)).toBe(false);
      expect(reasonOf(rows)).toBe(reason);
    }
    for (const key of ['adminOption', 'inheritOption', 'setOption'] as const) {
      for (const value of [null, undefined, 'true', 1]) {
        expect(reasonOf([{ ...VALID, memberships: [{ ...MEMBERSHIP, [key]: value }] }]), `${key} ${String(value)}`).toBe(`membership 0 has no ${key} (missing, or null) on a server of version 16 or later`);
      }
    }
    const ok = factsFromCatalogRows([{ ...VALID, memberships: [MEMBERSHIP] }]);
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.facts.memberships).toEqual([{ role: 'pg_read_all_data', member: 'lsc_app', grantor: 'postgres', adminOption: false, inheritOption: false, setOption: false }]);
    expect(factsFromCatalogRows([{ ...VALID, role: null }]).ok).toBe(true);
  });

  it('CT-43 only a SQLSTATE of five digits or capital letters, and all of it, is kept of an error; and what is said when the answer is nothing or cannot be read', async () => {
    const detailOf = async (code: unknown) => {
      const { client } = fakeClient({ select: { throws: sqlError(code as string) } });
      return (await inspectRoleCatalog(client)).problems[0]!.detail;
    };
    expect(await detailOf('42501')).toBe('the role cannot be assessed: the catalog could not be read (SQLSTATE 42501)');
    for (const code of ['ABC42501', '42501X', '4250a', '425', undefined, 42501, '']) expect(await detailOf(code), String(code)).toContain('(no SQLSTATE)');

    const nothing: CatalogClient = { query: (text) => (text === ROLE_CATALOG_SQL ? (Promise.resolve(undefined) as never) : Promise.resolve({ rows: [] })) };
    expect((await inspectRoleCatalog(nothing)).problems[0]!.detail).toBe('the role cannot be assessed: the answer of the catalog query is not a list of rows');

    const hostile = new Proxy([VALID], {
      get(target, key, receiver) {
        if (key === 'length') throw new Error('hostile');
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const unreadable: CatalogClient = { query: (text) => Promise.resolve(text === ROLE_CATALOG_SQL ? { rows: hostile } : { rows: [] }) };
    expect((await inspectRoleCatalog(unreadable)).problems[0]!.detail).toBe('the role cannot be assessed: the answer of the catalog query could not be read');
  });
});
