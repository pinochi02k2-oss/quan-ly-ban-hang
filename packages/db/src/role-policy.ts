/**
 * The policy of the application role (ADR-018 D3, Proposed), as a pure function over catalog data that was read
 * somewhere else. It connects to nothing, reads no environment, writes nothing and changes nothing it is given.
 *
 * The policy of `lsc_app`: LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT, a member
 * of no role, and no role a member of it. Phase 1 accepts no membership at all, the grant that PostgreSQL 16 makes to
 * a non-superuser creator included (D3.4, D4: Phase 1 only rejects it). A superuser is not constrained by any of
 * this, and a grant made after the catalog was read is not seen (the limits of ADR-018).
 *
 * Fail closed: input that is missing, of the wrong type or about another role cannot be assessed, and that is
 * reported as `unassessable`, never as `compliant`. A password, or anything else not named below, is not read and
 * never reaches the result.
 */

/** The only role this policy is about. */
export const POLICY_ROLE = 'lsc_app';

/** One attribute of the policy: how the catalog column reads, the SQL keyword, and the value the policy requires. */
interface AttributePolicy {
  readonly key: keyof RoleAttributes;
  readonly attribute: string;
  readonly expected: boolean;
}

/** The attributes in the order in which problems are reported. INHERIT is last and has a code of its own. */
const ATTRIBUTES: AttributePolicy[] = [
  { key: 'canLogin', attribute: 'LOGIN', expected: true },
  { key: 'isSuperuser', attribute: 'SUPERUSER', expected: false },
  { key: 'bypassRls', attribute: 'BYPASSRLS', expected: false },
  { key: 'canCreateDb', attribute: 'CREATEDB', expected: false },
  { key: 'canCreateRole', attribute: 'CREATEROLE', expected: false },
  { key: 'replication', attribute: 'REPLICATION', expected: false },
  { key: 'inherit', attribute: 'INHERIT', expected: false },
];
export const ROLE_ATTRIBUTE_POLICY: readonly AttributePolicy[] = Object.freeze(ATTRIBUTES.map((entry) => Object.freeze(entry)));

/** What `pg_roles` says about the role (rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolinherit). */
export interface RoleAttributes {
  readonly name: string;
  readonly canLogin: boolean;
  readonly isSuperuser: boolean;
  readonly bypassRls: boolean;
  readonly canCreateDb: boolean;
  readonly canCreateRole: boolean;
  readonly replication: boolean;
  readonly inherit: boolean;
}

/**
 * One row of `pg_auth_members` that involves the role, by role name. The three options exist from PostgreSQL 16; where
 * the server has no such column the caller passes `null`, which is a state of the data and not a problem.
 */
export interface MembershipRow {
  /** The role that is granted. */
  readonly role: string;
  /** The role that is a member of it. */
  readonly member: string;
  readonly grantor: string | null;
  readonly adminOption: boolean | null;
  readonly inheritOption: boolean | null;
  readonly setOption: boolean | null;
}

/** What the caller read. `role: null` means the read ran and found no such role. */
export interface RoleCatalogFacts {
  readonly role: RoleAttributes | null;
  /** Every `pg_auth_members` row in which the role is `roleid` or `member`; the empty array means there is none. */
  readonly memberships: readonly MembershipRow[];
}

export type RoleProblemCode =
  /** The role does not exist. */
  | 'ROLE_MISSING'
  /** One attribute other than INHERIT is not what the policy requires. */
  | 'ATTRIBUTE_WRONG'
  /** The role inherits the privileges of the roles it is a member of (it must be NOINHERIT). */
  | 'INHERIT'
  /** The role is a member of another role. */
  | 'MEMBER_OF'
  /** Another role is a member of the role. */
  | 'HAS_MEMBERS'
  /** The data cannot be assessed: it is missing, of the wrong type, or not about this role. */
  | 'CATALOG_INCOMPLETE';

export interface MembershipDiagnosis extends MembershipRow {
  /**
   * The row has the shape of the grant that PostgreSQL 16 makes to a non-superuser creator (ADMIN TRUE, SET FALSE,
   * INHERIT FALSE). Said for the person reading it; Phase 1 rejects every membership, this one included.
   */
  readonly automaticGrantShape: boolean;
}

export interface RoleProblem {
  readonly code: RoleProblemCode;
  readonly detail: string;
  /** ATTRIBUTE_WRONG and INHERIT. */
  readonly attribute?: string;
  readonly expected?: boolean;
  readonly actual?: boolean;
  /** MEMBER_OF and HAS_MEMBERS. */
  readonly membership?: MembershipDiagnosis;
}

/**
 * The exact counts, whatever part of them the list of problems shows. Only the TEXT of a result is bounded; every row
 * that was given is judged, and `summary` says how many problems there are in all.
 */
export interface RolePolicySummary {
  /** All problems found: for `unassessable`, all issues with the data. */
  readonly problems: number;
  /** Memberships of `lsc_app` in other roles. */
  readonly memberOf: number;
  /** Memberships of other roles in `lsc_app`. */
  readonly hasMembers: number;
  /** Problems that exist and are not listed in `problems` (counted in a summary line instead). */
  readonly omitted: number;
}

export type RolePolicyResult =
  | { readonly status: 'compliant'; readonly problems: readonly []; readonly summary: RolePolicySummary }
  | { readonly status: 'violations'; readonly problems: readonly RoleProblem[]; readonly summary: RolePolicySummary }
  | { readonly status: 'unassessable'; readonly problems: readonly RoleProblem[]; readonly summary: RolePolicySummary };

/** The most issues reported for one bad input; the rest are counted. */
export const MAX_ISSUES = 20;

/** The most membership problems listed in detail (MEMBER_OF and HAS_MEMBERS together); the rest are counted (ADR-018 FQ7). */
export const MAX_MEMBERSHIP_ISSUES = 50;

/** A name is shown in at most this many Unicode code points (a PostgreSQL name has at most 63 bytes, so real data is never cut). */
export const MAX_NAME_CODE_POINTS = 64;

/** What is shown of a name: itself, or its first 64 code points and an ellipsis. Only for text; the policy judges the whole name. */
export function boundedName(name: string): string {
  if (name.length <= MAX_NAME_CODE_POINTS) return name; // at most 64 UTF-16 units are at most 64 code points
  let count = 0;
  let end = 0;
  for (const character of name) {
    if (count === MAX_NAME_CODE_POINTS) break;
    count += 1;
    end += character.length;
  }
  return end >= name.length ? name : `${name.slice(0, end)}…`;
}

/** An array index in the sense of the language: a canonical decimal string below 2^32 - 1. */
const isArrayIndex = (key: string) => /^(?:0|[1-9][0-9]*)$/.test(key) && Number(key) < 2 ** 32 - 1;

/**
 * How many positions of the array have no own property, found from the own property NAMES (those that are not
 * enumerable too) and not by visiting every position: an array of length 2^32 - 1 with nothing in it costs as much as
 * an empty one. Not zero means a hole, or an array that is not what it says.
 */
function missingPositions(array: readonly unknown[]): number {
  let present = 0;
  for (const key of Object.getOwnPropertyNames(array)) if (isArrayIndex(key)) present += 1;
  return array.length - present;
}

/**
 * Plain data only: an object that has no prototype, or whose prototype is a root one (so also an object made in
 * another realm), and not an array. A class instance, or an object that borrows its fields from a prototype, is not
 * what a catalog read produces and is not trusted.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || Object.getPrototypeOf(prototype) === null;
}

/** A name for a line of text: quoted, and bounded. */
const quote = (name: string) => JSON.stringify(boundedName(name));

/**
 * The value of an OWN data property, and nothing else: an absent key is `undefined`, and an accessor (a getter would
 * run code and could answer differently each time) is reported and read as `undefined`. A property that is only
 * inherited is not read.
 */
function field(record: object, key: string, where: string, issues: string[]): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) return undefined;
  if (!('value' in descriptor)) {
    issues.push(`${where}: an accessor, not a value`);
    return undefined;
  }
  return descriptor.value;
}

type Parsed = { readonly ok: true; readonly facts: RoleCatalogFacts } | { readonly ok: false; readonly issues: readonly string[] };

function parseRow(row: unknown, where: string, issues: string[]): MembershipRow | undefined {
  if (!isPlainRecord(row)) {
    issues.push(`${where}: not a plain object`);
    return undefined;
  }
  const before = issues.length;
  const read = (key: string) => field(row, key, `${where}.${key}`, issues);
  const role = read('role');
  const member = read('member');
  const grantor = read('grantor');
  const options = (['adminOption', 'inheritOption', 'setOption'] as const).map((key) => [key, read(key)] as const);
  if (typeof role !== 'string' || role === '') issues.push(`${where}.role: not a non-empty string`);
  if (typeof member !== 'string' || member === '') issues.push(`${where}.member: not a non-empty string`);
  if (grantor !== null && (typeof grantor !== 'string' || grantor === '')) issues.push(`${where}.grantor: not a non-empty string or null`);
  for (const [key, value] of options) {
    if (value !== null && typeof value !== 'boolean') issues.push(`${where}.${key}: not a boolean or null`);
  }
  if (issues.length > before) return undefined;
  const [admin, inherit, set] = options.map(([, value]) => value as boolean | null);
  return { role: role as string, member: member as string, grantor: grantor as string | null, adminOption: admin ?? null, inheritOption: inherit ?? null, setOption: set ?? null };
}

/** Reads only the fields named in the types above, and says everything that is wrong with what it was given. */
function parseUnsafe(input: unknown): Parsed {
  const issues: string[] = [];
  if (!isPlainRecord(input)) return { ok: false, issues: ['the catalog data is not a plain object'] };

  let role: RoleAttributes | null = null;
  const beforeRole = issues.length;
  const rawRole = field(input, 'role', 'role', issues);
  if (rawRole === undefined) {
    if (issues.length === beforeRole) issues.push('role: not given (null means that the role was looked for and not found)');
  } else if (rawRole !== null) {
    if (!isPlainRecord(rawRole)) {
      issues.push('role: not a plain object or null');
    } else {
      const name = field(rawRole, 'name', 'role.name', issues);
      if (typeof name !== 'string' || name === '') issues.push('role.name: not a non-empty string');
      else if (name !== POLICY_ROLE) issues.push(`role.name: ${quote(name)} is not ${quote(POLICY_ROLE)}`);
      const flags: Partial<Record<keyof RoleAttributes, boolean>> = {};
      for (const { key } of ROLE_ATTRIBUTE_POLICY) {
        const value = field(rawRole, key, `role.${key}`, issues);
        if (typeof value === 'boolean') flags[key] = value;
        else issues.push(`role.${key}: not a boolean`);
      }
      if (issues.length === 0) role = { name: POLICY_ROLE, ...(flags as Omit<RoleAttributes, 'name'>) };
    }
  }

  const memberships: MembershipRow[] = [];
  const beforeMemberships = issues.length;
  const rawMemberships = field(input, 'memberships', 'memberships', issues);
  const missing = Array.isArray(rawMemberships) ? missingPositions(rawMemberships) : 0;
  if (!Array.isArray(rawMemberships)) {
    if (rawMemberships !== undefined || issues.length === beforeMemberships) issues.push('memberships: not an array (an empty array means that there is none)');
  } else if (missing !== 0) {
    // A hole is data that is missing. Found without visiting the positions, so a huge length is no cost; and nothing
    // else is read from an array that has one, which cannot be assessed anyway.
    issues.push(`memberships: ${Math.abs(missing)} position(s) are missing (a hole in the array)`);
  } else {
    // No limit on the number of rows: every row is read. By index, and every index is there (checked above).
    for (let index = 0; index < rawMemberships.length; index += 1) {
      const where = `memberships[${index}]`;
      const descriptor = Object.getOwnPropertyDescriptor(rawMemberships, String(index));
      if (descriptor === undefined) {
        issues.push(`${where}: missing (a hole in the array)`);
        continue;
      }
      if (!('value' in descriptor)) {
        issues.push(`${where}: an accessor, not a value`);
        continue;
      }
      const parsed = parseRow(descriptor.value, where, issues);
      if (parsed === undefined) continue;
      const involvesRole = parsed.role === POLICY_ROLE || parsed.member === POLICY_ROLE;
      if (!involvesRole) issues.push(`${where}: involves neither side the role ${quote(POLICY_ROLE)} (${quote(parsed.role)} and ${quote(parsed.member)})`);
      else if (parsed.role === parsed.member) issues.push(`${where}: the role is both the granted role and the member`);
      else memberships.push(parsed);
    }
  }

  if (issues.length === 0 && role === null && memberships.length > 0) {
    issues.push('role: null, but memberships of it were given');
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, facts: { role, memberships } };
}

/**
 * The result for a catalog that could not be read at all, or came back in a shape that cannot be used: not assessable,
 * with the reason. The reason is text of the caller's own; it must not carry data from the database.
 */
export function cannotAssess(reason: string): RolePolicyResult {
  return {
    status: 'unassessable',
    problems: [{ code: 'CATALOG_INCOMPLETE', detail: `the role cannot be assessed: ${reason}` }],
    summary: { problems: 1, memberOf: 0, hasMembers: 0, omitted: 0 },
  };
}

/** Whatever goes wrong while reading, the answer is "cannot be assessed", and the text of the error (it could hold data) is not kept. */
function parse(input: unknown): Parsed {
  try {
    return parseUnsafe(input);
  } catch {
    return { ok: false, issues: ['the data could not be read (reading a property threw)'] };
  }
}

const optionText = (value: boolean | null) => (value === null ? 'unknown' : String(value));

/** The row as it is shown: names bounded for the text (the row that was judged keeps the whole names). */
function diagnose(row: MembershipRow): MembershipDiagnosis {
  return {
    role: boundedName(row.role),
    member: boundedName(row.member),
    grantor: row.grantor === null ? null : boundedName(row.grantor),
    adminOption: row.adminOption,
    inheritOption: row.inheritOption,
    setOption: row.setOption,
    automaticGrantShape: row.adminOption === true && row.setOption === false && row.inheritOption === false,
  };
}

function membershipDetail(row: MembershipDiagnosis, direction: 'member of' | 'has member'): string {
  const text =
    `${POLICY_ROLE} ${direction === 'member of' ? `is a member of ${quote(row.role)}` : `has the member ${quote(row.member)} (of ${quote(row.role)})`}` +
    `, granted by ${row.grantor === null ? 'unknown' : quote(row.grantor)} (admin ${optionText(row.adminOption)}, inherit ${optionText(row.inheritOption)}, set ${optionText(row.setOption)})`;
  return row.automaticGrantShape
    ? `${text}; it has the shape of the grant that PostgreSQL 16 makes to a non-superuser creator, and Phase 1 rejects it`
    : `${text}; Phase 1 accepts no membership`;
}

/** By code unit, not by locale: the order, and so the result, is the same on every system. */
const byName = (a: string | null, b: string | null) => {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Judges what was read. `compliant` only when the role exists with exactly the policy and nothing is a member of it
 * or it of anything. Deterministic: the same data gives the same result, in any order of the membership rows.
 */
export function evaluateRolePolicy(input: unknown): RolePolicyResult {
  const parsed = parse(input);
  if (!parsed.ok) {
    const shown = parsed.issues.slice(0, MAX_ISSUES);
    const problems: RoleProblem[] = shown.map((issue) => ({ code: 'CATALOG_INCOMPLETE', detail: `the role cannot be assessed: ${issue}` }));
    if (parsed.issues.length > shown.length) {
      problems.push({ code: 'CATALOG_INCOMPLETE', detail: `the role cannot be assessed: ${parsed.issues.length - shown.length} more issue(s) not shown` });
    }
    return { status: 'unassessable', problems, summary: { problems: parsed.issues.length, memberOf: 0, hasMembers: 0, omitted: parsed.issues.length - shown.length } };
  }

  const { role, memberships } = parsed.facts;
  if (role === null) {
    return {
      status: 'violations',
      problems: [{ code: 'ROLE_MISSING', detail: `the role ${quote(POLICY_ROLE)} does not exist` }],
      summary: { problems: 1, memberOf: 0, hasMembers: 0, omitted: 0 },
    };
  }

  const problems: RoleProblem[] = [];
  for (const { key, attribute, expected } of ROLE_ATTRIBUTE_POLICY) {
    const actual = role[key] as boolean;
    if (actual === expected) continue;
    const required = `${expected ? '' : 'NO'}${attribute}`;
    if (key === 'inherit') {
      problems.push({ code: 'INHERIT', detail: `${POLICY_ROLE} is INHERIT (policy: ${required})`, attribute, expected, actual });
    } else {
      problems.push({ code: 'ATTRIBUTE_WRONG', detail: `${POLICY_ROLE} is ${actual ? '' : 'NO'}${attribute} (policy: ${required})`, attribute, expected, actual });
    }
  }

  const attributeProblems = problems.length;

  // Every row is judged and counted. Only the text is bounded: the first MAX_MEMBERSHIP_ISSUES rows (MEMBER_OF before
  // HAS_MEMBERS) are listed with their details, and the rest of each direction is one line that says how many.
  const sorted = [...memberships].sort((a, b) => byName(a.role, b.role) || byName(a.member, b.member) || byName(a.grantor, b.grantor));
  const memberOf = sorted.filter((r) => r.member === POLICY_ROLE);
  const hasMembers = sorted.filter((r) => r.role === POLICY_ROLE);
  let budget = MAX_MEMBERSHIP_ISSUES;
  let omitted = 0;
  const list = (rows: readonly MembershipRow[], code: 'MEMBER_OF' | 'HAS_MEMBERS', direction: 'member of' | 'has member', what: string) => {
    const shown = rows.slice(0, budget);
    budget -= shown.length;
    for (const row of shown) {
      const diagnosis = diagnose(row);
      problems.push({ code, detail: membershipDetail(diagnosis, direction), membership: diagnosis });
    }
    if (rows.length > shown.length) {
      omitted += rows.length - shown.length;
      problems.push({ code, detail: `${rows.length - shown.length} more ${what} not listed (${rows.length} in all)` });
    }
  };
  list(memberOf, 'MEMBER_OF', 'member of', `membership(s) of ${POLICY_ROLE} in other roles`);
  list(hasMembers, 'HAS_MEMBERS', 'has member', `membership(s) of other roles in ${POLICY_ROLE}`);

  const summary: RolePolicySummary = { problems: attributeProblems + memberOf.length + hasMembers.length, memberOf: memberOf.length, hasMembers: hasMembers.length, omitted };
  return summary.problems === 0 ? { status: 'compliant', problems: [], summary } : { status: 'violations', problems, summary };
}
