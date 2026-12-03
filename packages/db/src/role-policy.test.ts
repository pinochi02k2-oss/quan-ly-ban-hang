/**
 * The policy of the application role (ADR-018 D3, Proposed), as a pure function. No database, no server, no
 * environment: every input here is a value made in this file.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  boundedName,
  evaluateRolePolicy,
  POLICY_ROLE,
  ROLE_ATTRIBUTE_POLICY,
  type MembershipRow,
  type RoleAttributes,
  type RoleCatalogFacts,
  type RoleProblem,
} from './role-policy.ts';

const GOOD: RoleAttributes = {
  name: 'lsc_app',
  canLogin: true,
  isSuperuser: false,
  bypassRls: false,
  canCreateDb: false,
  canCreateRole: false,
  replication: false,
  inherit: false,
};

const facts = (role: RoleAttributes | null = GOOD, memberships: MembershipRow[] = []): RoleCatalogFacts => ({ role, memberships });

const row = (overrides: Partial<MembershipRow> = {}): MembershipRow => ({
  role: 'pg_read_all_data',
  member: 'lsc_app',
  grantor: 'postgres',
  adminOption: false,
  inheritOption: false,
  setOption: false,
  ...overrides,
});

/** Freezes a value and everything inside it, so that any write to it throws (a module is strict). */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const codes = (problems: readonly RoleProblem[]) => problems.map((p) => p.code);

describe('a role that meets the policy', () => {
  it('RP-01 exactly the policy and no membership is compliant, with no problem', () => {
    expect(evaluateRolePolicy(facts())).toEqual({ status: 'compliant', problems: [], summary: { problems: 0, memberOf: 0, hasMembers: 0, omitted: 0 } });
  });

  it('RP-02 the policy is what ADR-018 D3 says: LOGIN, and NO to the rest, INHERIT included', () => {
    expect(ROLE_ATTRIBUTE_POLICY.map((a) => [a.attribute, a.expected])).toEqual([
      ['LOGIN', true],
      ['SUPERUSER', false],
      ['BYPASSRLS', false],
      ['CREATEDB', false],
      ['CREATEROLE', false],
      ['REPLICATION', false],
      ['INHERIT', false],
    ]);
    expect(Object.isFrozen(ROLE_ATTRIBUTE_POLICY)).toBe(true);
    expect(ROLE_ATTRIBUTE_POLICY.every((a) => Object.isFrozen(a))).toBe(true);
    expect(POLICY_ROLE).toBe('lsc_app');
  });
});

describe('a role that is missing or has the wrong attributes', () => {
  it('RP-03 a role that was looked for and not found is ROLE_MISSING, and nothing else', () => {
    const result = evaluateRolePolicy(facts(null));
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['ROLE_MISSING']);
    expect(result.problems[0]?.detail).toContain('"lsc_app" does not exist');
  });

  it.each([
    ['canLogin', 'LOGIN', true, false],
    ['isSuperuser', 'SUPERUSER', false, true],
    ['bypassRls', 'BYPASSRLS', false, true],
    ['canCreateDb', 'CREATEDB', false, true],
    ['canCreateRole', 'CREATEROLE', false, true],
    ['replication', 'REPLICATION', false, true],
  ] as const)('RP-04 only %s wrong: one ATTRIBUTE_WRONG for %s, and nothing else', (key, attribute, expected, actual) => {
    const result = evaluateRolePolicy(facts({ ...GOOD, [key]: actual }));
    expect(result.status).toBe('violations');
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ code: 'ATTRIBUTE_WRONG', attribute, expected, actual });
    expect(result.problems[0]?.detail).toContain(attribute);
  });

  it('RP-05 INHERIT is its own code, not an attribute problem', () => {
    const result = evaluateRolePolicy(facts({ ...GOOD, inherit: true }));
    expect(result.status).toBe('violations');
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({ code: 'INHERIT', attribute: 'INHERIT', expected: false, actual: true });
    expect(result.problems[0]?.detail).toContain('NOINHERIT');
  });

  it('RP-06 every attribute wrong at once: each reported once, in the order of the policy, INHERIT last', () => {
    const everything: RoleAttributes = { ...GOOD, canLogin: false, isSuperuser: true, bypassRls: true, canCreateDb: true, canCreateRole: true, replication: true, inherit: true };
    const result = evaluateRolePolicy(facts(everything));
    expect(result.problems.map((p) => p.attribute)).toEqual(['LOGIN', 'SUPERUSER', 'BYPASSRLS', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'INHERIT']);
    expect(codes(result.problems)).toEqual([...Array(6).fill('ATTRIBUTE_WRONG'), 'INHERIT']);
  });
});

describe('membership', () => {
  it('RP-07 lsc_app a member of another role: MEMBER_OF, and not HAS_MEMBERS', () => {
    const result = evaluateRolePolicy(facts(GOOD, [row({ role: 'pg_read_all_data', member: 'lsc_app' })]));
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['MEMBER_OF']);
    expect(result.problems[0]?.membership).toMatchObject({ role: 'pg_read_all_data', member: 'lsc_app', grantor: 'postgres' });
    expect(result.problems[0]?.detail).toContain('is a member of "pg_read_all_data"');
  });

  it('RP-08 another role a member of lsc_app: HAS_MEMBERS, and not MEMBER_OF', () => {
    const result = evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: 'some_operator' })]));
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['HAS_MEMBERS']);
    expect(result.problems[0]?.membership).toMatchObject({ role: 'lsc_app', member: 'some_operator' });
    expect(result.problems[0]?.detail).toContain('has the member "some_operator"');
  });

  it('RP-09 both directions at once: both reported, MEMBER_OF first, whatever the order of the rows', () => {
    const memberOf = row({ role: 'pg_monitor', member: 'lsc_app' });
    const hasMember = row({ role: 'lsc_app', member: 'ops' });
    for (const rows of [[memberOf, hasMember], [hasMember, memberOf]]) {
      expect(codes(evaluateRolePolicy(facts(GOOD, rows)).problems)).toEqual(['MEMBER_OF', 'HAS_MEMBERS']);
    }
  });

  it('RP-10 a membership is a violation whatever its ADMIN, SET and INHERIT options, known or not', () => {
    const values = [true, false, null] as const;
    let rows = 0;
    for (const adminOption of values) {
      for (const inheritOption of values) {
        for (const setOption of values) {
          for (const direction of [{ role: 'lsc_app', member: 'ops' }, { role: 'pg_monitor', member: 'lsc_app' }]) {
            const result = evaluateRolePolicy(facts(GOOD, [row({ ...direction, adminOption, inheritOption, setOption })]));
            expect(result.status, JSON.stringify({ adminOption, inheritOption, setOption })).toBe('violations');
            expect(result.problems).toHaveLength(1);
            expect(result.problems[0]?.membership).toMatchObject({ adminOption, inheritOption, setOption });
            rows += 1;
          }
        }
      }
    }
    expect(rows).toBe(54);
  });

  it('RP-11 the grant that PostgreSQL 16 makes to a non-superuser creator is rejected, and said to have that shape', () => {
    const automatic = row({ role: 'lsc_app', member: 'provisioner', grantor: 'postgres', adminOption: true, inheritOption: false, setOption: false });
    const result = evaluateRolePolicy(facts(GOOD, [automatic]));
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['HAS_MEMBERS']);
    expect(result.problems[0]?.membership?.automaticGrantShape).toBe(true);
    expect(result.problems[0]?.detail).toContain('PostgreSQL 16');
    expect(result.problems[0]?.detail).toContain('Phase 1 rejects it');
  });

  it('RP-12 only that exact shape is called automatic; any other options are a plain membership, also rejected', () => {
    const shaped = (adminOption: boolean | null, inheritOption: boolean | null, setOption: boolean | null) =>
      evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: 'p', adminOption, inheritOption, setOption })])).problems[0]?.membership?.automaticGrantShape;
    expect(shaped(true, false, false)).toBe(true);
    expect(shaped(true, true, false)).toBe(false);
    expect(shaped(true, false, true)).toBe(false);
    expect(shaped(false, false, false)).toBe(false);
    expect(shaped(null, null, null)).toBe(false);
    const plain = evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: 'p', adminOption: false, inheritOption: true, setOption: true })]));
    expect(plain.problems[0]?.detail).toContain('accepts no membership');
    expect(plain.problems[0]?.detail).not.toContain('PostgreSQL 16');
  });

  it('RP-13 the same pair granted by two grantors is two rows, and both are reported', () => {
    const result = evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: 'ops', grantor: 'postgres' }), row({ role: 'lsc_app', member: 'ops', grantor: 'admin2' })]));
    expect(codes(result.problems)).toEqual(['HAS_MEMBERS', 'HAS_MEMBERS']);
    expect(result.problems.map((p) => p.membership?.grantor)).toEqual(['admin2', 'postgres']);
  });

  it('RP-14 wrong attributes and memberships together: all of them, attributes first', () => {
    const result = evaluateRolePolicy(facts({ ...GOOD, inherit: true, bypassRls: true }, [row({ role: 'lsc_app', member: 'ops' }), row({ role: 'pg_monitor', member: 'lsc_app' })]));
    expect(codes(result.problems)).toEqual(['ATTRIBUTE_WRONG', 'INHERIT', 'MEMBER_OF', 'HAS_MEMBERS']);
  });

  it('RP-15 a name with quotes or a line break is quoted in the text and cannot add a line to it', () => {
    const odd = 'x"\nINJECTED';
    const result = evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: odd })]));
    expect(result.problems[0]?.detail).not.toContain('\n');
    expect(result.problems[0]?.detail).toContain(JSON.stringify(odd));
    expect(result.problems[0]?.membership?.member).toBe(odd);
  });
});

describe('data that cannot be assessed is never clean', () => {
  const unassessable: [string, unknown][] = [
    ['undefined', undefined],
    ['null', null],
    ['a string', 'lsc_app'],
    ['a number', 1],
    ['an array', []],
    ['an empty object', {}],
    ['no role key, no memberships', { memberships: [] }],
    ['no memberships key', { role: GOOD }],
    ['role undefined', { role: undefined, memberships: [] }],
    ['memberships null', { role: GOOD, memberships: null }],
    ['memberships an object', { role: GOOD, memberships: {} }],
    ['role a string', { role: 'lsc_app', memberships: [] }],
    ['role an array', { role: [], memberships: [] }],
    ['role without a name', { role: { ...GOOD, name: undefined }, memberships: [] }],
    ['role with an empty name', { role: { ...GOOD, name: '' }, memberships: [] }],
    ['the data of another role', { role: { ...GOOD, name: 'postgres' }, memberships: [] }],
    ['a flag missing', { role: { ...GOOD, canLogin: undefined }, memberships: [] }],
    ['a flag a string', { role: { ...GOOD, isSuperuser: 'false' }, memberships: [] }],
    ['a flag a number', { role: { ...GOOD, inherit: 0 }, memberships: [] }],
    ['a flag null', { role: { ...GOOD, bypassRls: null }, memberships: [] }],
    ['a row that is not an object', { role: GOOD, memberships: ['x'] }],
    ['a row without a role', { role: GOOD, memberships: [{ ...row(), role: undefined }] }],
    ['a row with an empty member', { role: GOOD, memberships: [{ ...row(), member: '' }] }],
    ['a row with the grantor missing', { role: GOOD, memberships: [{ ...row(), grantor: undefined }] }],
    ['a row with an option a string', { role: GOOD, memberships: [{ ...row(), setOption: 'no' }] }],
    ['a row with an option missing', { role: GOOD, memberships: [{ ...row(), adminOption: undefined }] }],
    ['a row about two other roles', { role: GOOD, memberships: [row({ role: 'a', member: 'b' })] }],
    ['a row of the role in both places', { role: GOOD, memberships: [row({ role: 'lsc_app', member: 'lsc_app' })] }],
    ['no role, but memberships of it', { role: null, memberships: [row()] }],
  ];

  it.each(unassessable)('RP-16 %s: not assessable, never compliant, never "missing"', (_label, input) => {
    const result = evaluateRolePolicy(input);
    expect(result.status).toBe('unassessable');
    expect(result.problems.length).toBeGreaterThan(0);
    expect(codes(result.problems).every((code) => code === 'CATALOG_INCOMPLETE')).toBe(true);
    expect(result.problems.every((p) => p.detail.startsWith('the role cannot be assessed: '))).toBe(true);
  });

  it('RP-17 a valid row next to an invalid one does not make the data assessable', () => {
    const result = evaluateRolePolicy({ role: GOOD, memberships: [row({ role: 'lsc_app', member: 'ops' }), { ...row(), setOption: 'x' }] });
    expect(result.status).toBe('unassessable');
  });

  it('RP-18 many issues are shown up to a limit, and the rest are counted', () => {
    const memberships = Array.from({ length: 30 }, () => 'not a row');
    const result = evaluateRolePolicy({ role: GOOD, memberships });
    expect(result.status).toBe('unassessable');
    expect(result.problems).toHaveLength(21);
    expect(result.problems.at(-1)?.detail).toContain('10 more issue(s) not shown');
  });
});

describe('a hole in the data is missing data (found in review: forEach skipped it, and an empty list of three was clean)', () => {
  const member = row({ role: 'lsc_app', member: 'ops' });

  it('RP-24 an array with holes is not assessable: an empty one, one with a row after the holes, one made by delete', () => {
    const afterDelete = [member, member, member];
    delete afterDelete[1];
    const assigned: MembershipRow[] = new Array<MembershipRow>(3);
    assigned[2] = member;
    const literal = [, member];
    for (const memberships of [new Array<MembershipRow>(3), literal, afterDelete, assigned]) {
      const result = evaluateRolePolicy({ role: GOOD, memberships });
      expect(result.status).toBe('unassessable');
      expect(codes(result.problems).every((code) => code === 'CATALOG_INCOMPLETE')).toBe(true);
      expect(result.problems.some((p) => p.detail.includes('a hole in the array'))).toBe(true);
    }
  });

  it('RP-25 a hole next to a real violation does not turn it into an answer: still not assessable', () => {
    const result = evaluateRolePolicy({ role: { ...GOOD, inherit: true }, memberships: [member, , member] });
    expect(result.status).toBe('unassessable');
  });

  it('RP-26 a sparse array of any length fails closed, and the positions are not walked: no trap sees an index', () => {
    // Deterministic, no clock: a Proxy over the array records every key that anything asks for. A scan of the
    // missing positions would ask for them one by one; the detection asks for the own property names once.
    for (const length of [1001, 1e6, 2 ** 32 - 1]) {
      const asked: string[] = [];
      const record = (trap: string) => (_target: unknown, key: string | symbol) => {
        asked.push(`${trap}:${String(key)}`);
        return undefined as never;
      };
      const watched = new Proxy(new Array<MembershipRow>(length), {
        get: (target, key) => {
          asked.push(`get:${String(key)}`);
          return Reflect.get(target, key) as unknown;
        },
        getOwnPropertyDescriptor: (target, key) => {
          asked.push(`descriptor:${String(key)}`);
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
        has: record('has') as never,
        ownKeys: (target) => {
          asked.push('ownKeys');
          return Reflect.ownKeys(target);
        },
      });
      const result = evaluateRolePolicy({ role: GOOD, memberships: watched });
      expect(result.status, `length ${length}`).toBe('unassessable');
      expect(result.problems[0]?.detail).toContain(`${length} position(s) are missing (a hole in the array)`);
      expect(result.summary).toEqual({ problems: 1, memberOf: 0, hasMembers: 0, omitted: 0 });
      expect(asked.filter((entry) => /:\d+$/.test(entry)), 'a numeric index was asked for').toEqual([]);
      expect(asked.filter((entry) => entry === 'ownKeys')).toHaveLength(1);
    }
  });

  it('RP-27 more than 1000 valid rows are all read: 1500 rows are 1500 violations, none left out', () => {
    const rows = Array.from({ length: 1500 }, (_, i) => row({ role: 'lsc_app', member: `m${String(i).padStart(4, '0')}` }));
    const result = evaluateRolePolicy({ role: GOOD, memberships: rows });
    expect(result.status).toBe('violations');
    expect(result.summary).toEqual({ problems: 1500, memberOf: 0, hasMembers: 1500, omitted: 1450 });
  });

  it('RP-32 numeric own properties that are not enumerable still count: they are present, and a missing one is still a hole', () => {
    const member = row({ role: 'lsc_app', member: 'ops' });
    const hidden: MembershipRow[] = [];
    Object.defineProperty(hidden, '0', { value: member, enumerable: false, writable: true, configurable: true });
    expect(Object.keys(hidden)).toEqual([]); // enumeration would see nothing; the own names see it
    const present = evaluateRolePolicy({ role: GOOD, memberships: hidden });
    expect(present.status).toBe('violations');
    expect(codes(present.problems)).toEqual(['HAS_MEMBERS']);

    const hole: MembershipRow[] = [];
    Object.defineProperty(hole, '1', { value: member, enumerable: false, writable: true, configurable: true });
    expect(hole.length).toBe(2);
    const result = evaluateRolePolicy({ role: GOOD, memberships: hole });
    expect(result.status).toBe('unassessable');
    expect(result.problems[0]?.detail).toContain('1 position(s) are missing');
  });

  it('RP-33 a key that only looks like an index is not one: "01", "-1", "1.5" and "4294967295" do not fill a position', () => {
    const lookalike: unknown[] = new Array<unknown>(1);
    for (const key of ['01', '-1', '1.5', String(2 ** 32 - 1)]) Object.defineProperty(lookalike, key, { value: 1, enumerable: true, configurable: true, writable: true });
    const result = evaluateRolePolicy({ role: GOOD, memberships: lookalike });
    expect(result.status).toBe('unassessable');
    expect(result.problems[0]?.detail).toContain('1 position(s) are missing');
  });
});

describe('the text of a result is bounded, and what was judged is not (FQ7)', () => {
  const rowsOf = (count: number, direction: 'has' | 'of', prefix = 'm') =>
    Array.from({ length: count }, (_, i) =>
      direction === 'has' ? row({ role: 'lsc_app', member: `${prefix}${String(i).padStart(5, '0')}` }) : row({ role: `${prefix}${String(i).padStart(5, '0')}`, member: 'lsc_app' }),
    );

  it('RP-30 at most 50 memberships are listed, MEMBER_OF first, and the rest is one line per direction with the exact count', () => {
    const result = evaluateRolePolicy(facts(GOOD, [...rowsOf(120, 'of'), ...rowsOf(80, 'has')]));
    expect(result.status).toBe('violations');
    expect(result.summary).toEqual({ problems: 200, memberOf: 120, hasMembers: 80, omitted: 150 });
    const detailed = result.problems.filter((p) => p.membership !== undefined);
    expect(detailed).toHaveLength(50);
    expect(detailed.every((p) => p.code === 'MEMBER_OF')).toBe(true);
    const lines = result.problems.filter((p) => p.membership === undefined);
    expect(lines.map((p) => p.code)).toEqual(['MEMBER_OF', 'HAS_MEMBERS']);
    expect(lines[0]?.detail).toContain('70 more');
    expect(lines[0]?.detail).toContain('(120 in all)');
    expect(lines[1]?.detail).toContain('80 more');
    expect(lines[1]?.detail).toContain('(80 in all)');
    expect(result.problems).toHaveLength(52);
  });

  it('RP-31 the 50 are shared across the two directions, in order', () => {
    const result = evaluateRolePolicy(facts(GOOD, [...rowsOf(30, 'of'), ...rowsOf(40, 'has')]));
    expect(result.summary).toEqual({ problems: 70, memberOf: 30, hasMembers: 40, omitted: 20 });
    expect(result.problems.filter((p) => p.code === 'MEMBER_OF' && p.membership)).toHaveLength(30);
    expect(result.problems.filter((p) => p.code === 'HAS_MEMBERS' && p.membership)).toHaveLength(20);
    expect(result.problems.at(-1)?.detail).toContain('20 more');
  });

  it('RP-34 exactly 50 are all listed with no summary line, and 51 have one that says "1 more"', () => {
    const fifty = evaluateRolePolicy(facts(GOOD, rowsOf(50, 'has')));
    expect(fifty.problems).toHaveLength(50);
    expect(fifty.summary).toEqual({ problems: 50, memberOf: 0, hasMembers: 50, omitted: 0 });
    const fiftyOne = evaluateRolePolicy(facts(GOOD, rowsOf(51, 'has')));
    expect(fiftyOne.problems).toHaveLength(51);
    expect(fiftyOne.problems.at(-1)?.detail).toContain('1 more');
    expect(fiftyOne.summary).toEqual({ problems: 51, memberOf: 0, hasMembers: 51, omitted: 1 });
  });

  it('RP-35 bounding never makes a result compliant, and the attribute problems are all kept beside the bounded list', () => {
    const attributes: RoleAttributes = { ...GOOD, canLogin: false, inherit: true };
    const result = evaluateRolePolicy(facts(attributes, rowsOf(100000, 'has')));
    expect(result.status).toBe('violations');
    expect(result.summary).toEqual({ problems: 100002, memberOf: 0, hasMembers: 100000, omitted: 99950 });
    expect(codes(result.problems).slice(0, 2)).toEqual(['ATTRIBUTE_WRONG', 'INHERIT']);
    expect(result.problems).toHaveLength(2 + 50 + 1);
  });

  it('RP-36 a name is shown in at most 64 code points; 64 is whole, 65 is cut and says so, and no character is split', () => {
    expect(boundedName('a'.repeat(64))).toBe('a'.repeat(64));
    expect(boundedName('a'.repeat(65))).toBe(`${'a'.repeat(64)}…`);
    const astral = '\u{1F600}'.repeat(64);
    expect(boundedName(astral)).toBe(astral);
    const cut = boundedName('\u{1F600}'.repeat(65));
    expect(cut).toBe(`${astral}…`);
    expect([...cut]).toHaveLength(65);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut)).toBe(false);
    expect(boundedName('')).toBe('');
  });

  it('RP-37 a long name is cut in the text and in the listed row, and is not cut in what is judged', () => {
    const long = `ops_${'x'.repeat(200)}`;
    const result = evaluateRolePolicy(facts(GOOD, [row({ role: 'lsc_app', member: long }), row({ role: long, member: 'lsc_app' })]));
    expect(result.status).toBe('violations');
    for (const problem of result.problems) {
      expect(problem.detail).not.toContain(long);
      expect(problem.detail.length).toBeLessThan(600);
      expect([...(problem.membership?.member ?? '')].length).toBeLessThanOrEqual(65);
      expect([...(problem.membership?.role ?? '')].length).toBeLessThanOrEqual(65);
    }
    // Judged whole: a name that only starts like the role is another role, not the role.
    const lookalike = evaluateRolePolicy(facts(GOOD, [row({ role: `lsc_app${'y'.repeat(100)}`, member: 'pg_other' })]));
    expect(lookalike.status).toBe('unassessable');
    // And a name that is cut to the policy role would not be taken for it either.
    const huge = evaluateRolePolicy({ role: { ...GOOD, name: `lsc_app${'z'.repeat(1e6)}` }, memberships: [] });
    expect(huge.status).toBe('unassessable');
    expect(huge.problems[0]?.detail.length).toBeLessThan(400);
  });

  it('RP-38 the summary counts the issues of data that cannot be assessed, and shows at most 20 of them', () => {
    const result = evaluateRolePolicy({ role: GOOD, memberships: Array.from({ length: 30 }, () => 'not a row') });
    expect(result.status).toBe('unassessable');
    expect(result.summary).toEqual({ problems: 30, memberOf: 0, hasMembers: 0, omitted: 10 });
  });

  it('RP-39 the summary of the simple results is exact too', () => {
    expect(evaluateRolePolicy(facts(null)).summary).toEqual({ problems: 1, memberOf: 0, hasMembers: 0, omitted: 0 });
    expect(evaluateRolePolicy(facts({ ...GOOD, inherit: true })).summary).toEqual({ problems: 1, memberOf: 0, hasMembers: 0, omitted: 0 });
  });
});

describe('data that runs code, or is not its own, is not trusted (found in review: a getter made the function throw)', () => {
  const marker = 'marker-77aa31';
  const boom = () => {
    throw new Error(marker);
  };
  const withGetter = (target: object, key: string, get: () => unknown = boom) => Object.defineProperty(target, key, { get, enumerable: true, configurable: true });

  const hostile: [string, () => unknown][] = [
    ['a getter for role at the top', () => withGetter({ memberships: [] }, 'role')],
    ['a getter for memberships at the top', () => withGetter({ role: GOOD }, 'memberships')],
    ['a getter for a flag of the role', () => ({ role: withGetter({ ...GOOD, canLogin: undefined }, 'canLogin'), memberships: [] })],
    ['a getter for the name of the role', () => ({ role: withGetter({ ...GOOD, name: undefined }, 'name'), memberships: [] })],
    ['a getter for a field of a row', () => ({ role: GOOD, memberships: [withGetter({ ...row({ role: 'lsc_app', member: 'ops' }), setOption: undefined }, 'setOption')] })],
    ['a getter for an entry of the array', () => ({ role: GOOD, memberships: withGetter([row({ role: 'lsc_app', member: 'ops' })], '0') })],
    ['a getter that answers well, role', () => withGetter({ memberships: [] }, 'role', () => GOOD)],
    ['a getter that answers well, memberships', () => withGetter({ role: GOOD }, 'memberships', () => [])],
    ['a proxy whose descriptors throw', () => new Proxy({ role: GOOD, memberships: [] }, { getOwnPropertyDescriptor: boom })],
    ['a proxy that answers true to every read', () => ({ role: new Proxy({}, { get: (_target, key) => (key === 'name' ? 'lsc_app' : false) }), memberships: [] })],
    ['a role that only inherits its fields', () => ({ role: Object.create(GOOD) as unknown, memberships: [] })],
    ['a row that only inherits its fields', () => ({ role: GOOD, memberships: [Object.create(row({ role: 'lsc_app', member: 'ops' })) as unknown] })],
    ['a class instance at the top', () => new (class Facts { role = GOOD; memberships = []; })()],
    ['a class instance as the role', () => ({ role: new (class Role { name = 'lsc_app'; canLogin = true; isSuperuser = false; bypassRls = false; canCreateDb = false; canCreateRole = false; replication = false; inherit = false; })(), memberships: [] })],
  ];

  it.each(hostile)('RP-28 %s: not assessable, no throw, and the message of the error is not kept', (_label, build) => {
    const result = evaluateRolePolicy(build());
    expect(result.status).toBe('unassessable');
    expect(codes(result.problems).every((code) => code === 'CATALOG_INCOMPLETE')).toBe(true);
    expect(JSON.stringify(result)).not.toContain(marker);
  });

  it('RP-29 plain data in the other forms is still accepted: no prototype, a root prototype, another realm', () => {
    const noPrototype = Object.assign(Object.create(null) as Record<string, unknown>, { role: Object.assign(Object.create(null) as object, GOOD), memberships: [] });
    expect(evaluateRolePolicy(noPrototype).status).toBe('compliant');
    const foreign = runInNewContext(`({ role: ${JSON.stringify(GOOD)}, memberships: [{ role: 'lsc_app', member: 'ops', grantor: 'postgres', adminOption: true, inheritOption: false, setOption: false }] })`) as unknown;
    expect(foreign instanceof Object).toBe(false); // really made in another realm
    const result = evaluateRolePolicy(foreign);
    expect(result.status).toBe('violations');
    expect(codes(result.problems)).toEqual(['HAS_MEMBERS']);
  });
});

describe('the function itself', () => {
  const cases: [string, unknown][] = [
    ['compliant', facts()],
    ['missing', facts(null)],
    ['wrong attributes', facts({ ...GOOD, canCreateRole: true, inherit: true })],
    ['both directions', facts(GOOD, [row({ role: 'lsc_app', member: 'ops' }), row({ role: 'pg_monitor', member: 'lsc_app' })])],
    ['not assessable', { role: GOOD }],
  ];

  it.each(cases)('RP-19 %s: the input is not changed (a frozen copy of it, equal to the original afterwards)', (_label, input) => {
    // An independent copy is frozen, never the input: the fixtures are shared, and freezing one would change the tests after it.
    const original = structuredClone(input);
    const frozen = deepFreeze(structuredClone(input));
    expect(() => evaluateRolePolicy(frozen)).not.toThrow();
    expect(frozen).toEqual(original);
    expect(Object.isFrozen(GOOD), 'the shared fixture stays unfrozen').toBe(false);
  });

  it('RP-40 N1: a result of the frozen copy is the result of the original', () => {
    for (const [, input] of cases) expect(evaluateRolePolicy(deepFreeze(structuredClone(input)))).toEqual(evaluateRolePolicy(input));
  });

  it.each(cases)('RP-20 %s: the same data gives the same result every time', (_label, input) => {
    const first = evaluateRolePolicy(input);
    expect(evaluateRolePolicy(structuredClone(input))).toEqual(first);
    expect(evaluateRolePolicy(input)).toEqual(first);
  });

  it('RP-21 the order of the membership rows does not change the result', () => {
    const rows = [
      row({ role: 'lsc_app', member: 'b', grantor: 'x' }),
      row({ role: 'lsc_app', member: 'a', grantor: 'y' }),
      row({ role: 'lsc_app', member: 'a', grantor: 'x' }),
      row({ role: 'pg_monitor', member: 'lsc_app', grantor: 'z' }),
      row({ role: 'pg_read_all_data', member: 'lsc_app', grantor: 'z' }),
    ];
    const expected = evaluateRolePolicy(facts(GOOD, rows));
    const rotations = rows.map((_, i) => [...rows.slice(i), ...rows.slice(0, i)]);
    for (const order of [...rotations, [...rows].reverse()]) expect(evaluateRolePolicy(facts(GOOD, order))).toEqual(expected);
    expect(expected.problems.map((p) => `${p.code} ${p.membership?.role}/${p.membership?.member}/${p.membership?.grantor}`)).toEqual([
      'MEMBER_OF pg_monitor/lsc_app/z',
      'MEMBER_OF pg_read_all_data/lsc_app/z',
      'HAS_MEMBERS lsc_app/a/x',
      'HAS_MEMBERS lsc_app/a/y',
      'HAS_MEMBERS lsc_app/b/x',
    ]);
  });

  it('RP-22 anything it was not asked to read never reaches the result: a password, a hash, a connection string', () => {
    const marker = 'marker-3f9c1b';
    const withExtras = {
      password: marker,
      role: { ...GOOD, rolpassword: `SCRAM-SHA-256$${marker}`, connectionString: `postgres://lsc_app:${marker}@h/db` },
      memberships: [{ ...row({ role: 'lsc_app', member: 'ops' }), password: marker, secret: marker }],
    };
    for (const input of [withExtras, { ...withExtras, role: null, memberships: [] }, { ...withExtras, memberships: 'x' }, { ...withExtras, role: { ...withExtras.role, inherit: 1 } }]) {
      expect(JSON.stringify(evaluateRolePolicy(input))).not.toContain(marker);
    }
  });

  it('RP-23 the module is pure: it imports nothing, and has no call that reads the environment, the clock or the network', () => {
    const source = readFileSync(fileURLToPath(new URL('./role-policy.ts', import.meta.url)), 'utf8');
    // Code only: the comments say what it does not do.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const forbidden of [/^\s*import\s/m, /\brequire\s*\(/, /\bimport\s*\(/, /\bprocess\b/, /\bpg\b/, /\bfetch\s*\(/, /\bDate\b/, /Math\.random/, /\bconsole\b/, /\bfs\b/, /\bawait\b/, /\basync\b/]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
  });
});
