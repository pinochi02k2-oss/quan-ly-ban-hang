/**
 * The read-only reader of the catalog for the role policy (ADR-018 D3, Proposed; S4.2A). It reads what the policy
 * of role-policy.ts judges, from `pg_roles` and `pg_auth_members`, and hands it over in exactly the shape that
 * `evaluateRolePolicy()` takes.
 *
 * It writes nothing and takes no lock. It never opens, commits or rolls back the transaction of its caller: the read
 * is held in a SAVEPOINT of its own, so a failed statement leaves the transaction usable (a transaction that was
 * already in error before the savepoint cannot be saved by it, and the reader says so and does not pretend).
 *
 * Fail closed. A failure to read, in any form, is "cannot be assessed" and never an empty list: a query that throws, a
 * result that is not exactly one row, a name or option that did not come back, a server older than PostgreSQL 16. The
 * only way to `ROLE_MISSING` is a read that succeeded and found no such role. The error text of the server is not kept,
 * only its SQLSTATE.
 *
 * Not read, ever: `pg_authid`, a password, a hash. Only the policy role is looked up, by a parameter, and only the rows
 * of `pg_auth_members` that involve it, all of them: there is no LIMIT, no paging, no cut.
 *
 * Calls on one client must not overlap: the savepoint has one fixed name, and two reads in flight on one connection
 * would share it. A connection runs one statement at a time anyway.
 *
 * The caller opens the transaction, as migrate() and status() do. A savepoint exists only inside a transaction block:
 * called outside one (autocommit), the savepoint cannot be made, nothing else is sent, and the answer is "cannot be
 * assessed" (SQLSTATE 25P01), which is the safe answer and a mistake of the caller to be seen in a test.
 */
import { cannotAssess, evaluateRolePolicy, POLICY_ROLE, type MembershipRow, type RoleCatalogFacts, type RolePolicyResult } from './role-policy.ts';

/** The least of what `pg.Client` has: a client of that package fits, and so does a stand-in in a test. */
export interface CatalogClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Fixed, and internal: the one name this reader gives to its savepoint. */
export const ROLE_CATALOG_SAVEPOINT = 'lsc_role_catalog_read';

/** PostgreSQL 16 is the first version that records ADMIN, INHERIT and SET on a membership. */
const MINIMUM_SERVER_VERSION_NUM = 160000;

/**
 * One SELECT, so one snapshot for the role and for every membership. The name of the role is `$1`.
 *
 * The three options are taken from `to_jsonb(m)`, by the names of the keys, and not as columns: a column that a
 * server does not have would stop the statement at parse time, before the version could be read and refused. A key that
 * is not there comes back as a JSON null, which the mapper refuses on every server of version 16 or later; the version
 * is read in the same statement and an older server is refused first.
 *
 * Every join is a LEFT JOIN, so that a role that cannot be resolved cannot drop a membership out of the list; the
 * oids come back too, and the mapper treats a missing name as a failure to read. The list is ordered by oids, the same
 * for every reader of the same state, and has no LIMIT.
 */
export const ROLE_CATALOG_SQL = `
WITH target AS (
  SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = $1::pg_catalog.name
)
SELECT
  pg_catalog.current_setting('server_version_num') AS server_version_num,
  (SELECT pg_catalog.jsonb_build_object(
            'name', r.rolname::pg_catalog.text,
            'canLogin', r.rolcanlogin,
            'isSuperuser', r.rolsuper,
            'bypassRls', r.rolbypassrls,
            'canCreateDb', r.rolcreatedb,
            'canCreateRole', r.rolcreaterole,
            'replication', r.rolreplication,
            'inherit', r.rolinherit)
     FROM pg_catalog.pg_roles r
    WHERE r.oid = (SELECT t.oid FROM target t)) AS role,
  (SELECT COALESCE(
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'role', g.rolname::pg_catalog.text,
                'roleOid', m.roleid::pg_catalog.text,
                'member', mem.rolname::pg_catalog.text,
                'memberOid', m.member::pg_catalog.text,
                'grantor', gr.rolname::pg_catalog.text,
                'grantorOid', m.grantor::pg_catalog.text,
                'adminOption', pg_catalog.to_jsonb(m) -> 'admin_option',
                'inheritOption', pg_catalog.to_jsonb(m) -> 'inherit_option',
                'setOption', pg_catalog.to_jsonb(m) -> 'set_option')
              ORDER BY m.roleid, m.member, m.grantor),
            '[]'::pg_catalog.jsonb)
     FROM pg_catalog.pg_auth_members m
     LEFT JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
     LEFT JOIN pg_catalog.pg_roles mem ON mem.oid = m.member
     LEFT JOIN pg_catalog.pg_roles gr ON gr.oid = m.grantor
    WHERE m.roleid = (SELECT t.oid FROM target t) OR m.member = (SELECT t.oid FROM target t)) AS memberships
`;

type Mapped = { readonly ok: true; readonly facts: RoleCatalogFacts } | { readonly ok: false; readonly reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isOid = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

/**
 * What the query answered, as the facts of the policy; or the reason it cannot be used. Pure. Checks everything the
 * policy cannot: that there is one row, that the version is known and recent enough, that every name that a join had to
 * find was found, and that every option is a boolean. The reason never carries a value from the data.
 */
export function factsFromCatalogRows(rows: unknown): Mapped {
  if (!Array.isArray(rows)) return { ok: false, reason: 'the answer of the catalog query is not a list of rows' };
  if (rows.length !== 1) return { ok: false, reason: `the catalog query answered ${rows.length} rows, not one` };
  const row: unknown = rows[0];
  if (!isRecord(row)) return { ok: false, reason: 'the row of the catalog query is not an object' };

  const version = row['server_version_num'];
  if (typeof version !== 'string' || !/^[0-9]+$/.test(version)) return { ok: false, reason: 'the server did not say its version' };
  if (Number(version) < MINIMUM_SERVER_VERSION_NUM) return { ok: false, reason: 'the server is older than PostgreSQL 16, which does not record ADMIN, INHERIT and SET on a membership' };

  const role = row['role'];
  if (role !== null && !isRecord(role)) return { ok: false, reason: 'the role of the catalog query is not an object or null' };

  const rawMemberships = row['memberships'];
  if (!Array.isArray(rawMemberships)) return { ok: false, reason: 'the memberships of the catalog query are not a list' };
  const memberships: MembershipRow[] = [];
  for (let index = 0; index < rawMemberships.length; index += 1) {
    const entry: unknown = rawMemberships[index];
    if (!isRecord(entry)) return { ok: false, reason: `membership ${index} is not an object` };
    if (!isOid(entry['roleOid']) || !isOid(entry['memberOid']) || !isOid(entry['grantorOid'])) return { ok: false, reason: `membership ${index} has no valid role oid, member oid or grantor oid` };
    // A name that is not there is a role that the join could not find; it is never taken for "no membership".
    if (!isName(entry['role']) || !isName(entry['member']) || !isName(entry['grantor'])) return { ok: false, reason: `membership ${index} has a role, member or grantor that was not resolved` };
    for (const key of ['adminOption', 'inheritOption', 'setOption'] as const) {
      if (typeof entry[key] !== 'boolean') return { ok: false, reason: `membership ${index} has no ${key} (missing, or null) on a server of version 16 or later` };
    }
    memberships.push({
      role: entry['role'],
      member: entry['member'],
      grantor: entry['grantor'],
      adminOption: entry['adminOption'] as boolean,
      inheritOption: entry['inheritOption'] as boolean,
      setOption: entry['setOption'] as boolean,
    });
  }
  // The role and the rows go on as they came: the policy checks them again, field by field, and fails closed.
  return { ok: true, facts: { role: role as RoleCatalogFacts['role'], memberships } };
}

/** The SQLSTATE of an error, if it has one, and nothing else of it: the message of a server can hold values. */
function sqlstate(error: unknown): string {
  const code = isRecord(error) ? error['code'] : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/**
 * The state of the policy role in the catalog the client is connected to, judged by the policy. Never throws.
 *
 * Statements sent, in this order: SAVEPOINT, the one SELECT, then RELEASE; or, if the SELECT failed, ROLLBACK TO and
 * RELEASE. If the savepoint cannot be made, nothing else is sent. Nothing outside the savepoint is touched, and the
 * transaction of the caller is never begun, committed or rolled back.
 */
export async function inspectRoleCatalog(client: CatalogClient): Promise<RolePolicyResult> {
  try {
    return await inspect(client);
  } catch {
    // Nothing in inspect() is meant to throw; if something does, the answer is still "cannot be assessed".
    return cannotAssess('the catalog could not be read (an unexpected failure)');
  }
}

async function inspect(client: CatalogClient): Promise<RolePolicyResult> {
  try {
    await client.query(`SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
  } catch (error) {
    return cannotAssess(`the catalog could not be read: the savepoint could not be made (${sqlstate(error)})`);
  }

  let answer: { rows: unknown[] } | undefined;
  let failure: unknown;
  let failed = false;
  try {
    answer = await client.query(ROLE_CATALOG_SQL, [POLICY_ROLE]);
  } catch (error) {
    failed = true;
    failure = error;
  }

  if (failed) {
    try {
      await client.query(`ROLLBACK TO SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
      await client.query(`RELEASE SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
    } catch (error) {
      return cannotAssess(`the catalog could not be read (${sqlstate(failure)}) and the savepoint could not be rolled back (${sqlstate(error)})`);
    }
    return cannotAssess(`the catalog could not be read (${sqlstate(failure)})`);
  }

  // The read worked. What it said is judged below; the savepoint is released either way, so that the caller's
  // transaction is left as it was found.
  let result: RolePolicyResult;
  try {
    const mapped = factsFromCatalogRows(answer?.rows);
    result = mapped.ok ? evaluateRolePolicy(mapped.facts) : cannotAssess(mapped.reason);
  } catch {
    result = cannotAssess('the answer of the catalog query could not be read');
  }
  try {
    await client.query(`RELEASE SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`);
  } catch (error) {
    return cannotAssess(`the catalog was read and the savepoint could not be released (${sqlstate(error)})`);
  }
  return result;
}
