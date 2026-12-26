import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { addMember, createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';

const NAME_0064 = '0064_order_confirmer_role.sql';
/** The reviewed file. If 0064 changes, this hash (and the review) must change with it. */
const SHA_0064 = '8b7e182bab4b448f080d7d41f0c41b2e44ef5bac0678454f1ae0243af9096973';
const HOLD_0064 = [{ name: NAME_0064, sha256: SHA_0064, reason: 'ROL-30: stop before 0064, with shops that exist already' }];
const ROLE = 'order_confirmer';

/**
 * Step 5 of 11.D (ADR-016 §3.6, X-1): the role for confirming orders by hand reaches the shops that exist already, on a database of its own
 * that was migrated to 0063 first. Every shop gets the role without a member, and no member gains or loses a permission by it. What the role
 * then allows: order-confirmer.test.ts.
 */
describe('migration 0064: the role order_confirmer in shops that exist already (ROL-30)', () => {
  const name = `lsc_test_m0064_${randomBytes(6).toString('hex')}`;
  let url: string;
  let db: pg.Pool;
  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };

  /** A shop with an owner and members with these roles. */
  const shop = async (members: string[][] = []) => {
    const sfx = randomBytes(3).toString('hex');
    const user = (n: string) => createUser(db, { email: `${n}.${sfx}@example.test`, displayName: n, password: 'Pw-x-123456' });
    const owner = await user('owner');
    const id = await provisionTenant(db, { slug: `m64-${sfx}`, name: `m64 ${sfx}`, ownerUserId: owner });
    const memberships: string[] = [];
    for (const [n, roleCodes] of members.entries()) memberships.push(await addMember(db, { tenantId: id, userId: await user(`m${n}`), roleCodes }));
    return { id, owner, memberships };
  };
  /** What each member may do, as the application reads it: through their roles. */
  const effective = async () =>
    (
      await db.query<{ membership: string; permissions: string[] }>(
        `SELECT m.id AS membership, coalesce(array_agg(DISTINCT p.permission_code ORDER BY p.permission_code) FILTER (WHERE p.permission_code IS NOT NULL), '{}') AS permissions
           FROM tenant_members m
           LEFT JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
           LEFT JOIN role_permissions p ON p.tenant_id = mr.tenant_id AND p.role_id = mr.role_id
          GROUP BY m.id ORDER BY m.id`,
      )
    ).rows;
  /** The role in each shop, a shop without it included. */
  const roleOf = async (shops: string[]) =>
    (
      await db.query(
        `SELECT t.id AS shop, r.name, r.is_system AS system,
                (SELECT array_agg(p.permission_code) FROM role_permissions p WHERE p.tenant_id = r.tenant_id AND p.role_id = r.id) AS permissions,
                (SELECT count(*)::int FROM tenant_member_roles m WHERE m.tenant_id = r.tenant_id AND m.role_id = r.id) AS members
           FROM tenants t LEFT JOIN roles r ON r.tenant_id = t.id AND r.code = $2 WHERE t.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], t.id)`,
        [shops, ROLE],
      )
    ).rows;

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${name}`);
    const u = new URL(inject('adminUrl'));
    u.pathname = `/${name}`;
    url = u.toString();
    expect((await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: HOLD_0064 })).at(-1)).toBe('0063_order_content_version.sql');
    db = new pg.Pool({ connectionString: url, max: 2 });
  }, 180_000);
  afterAll(async () => {
    await db?.end();
    await dropDatabase(name);
  });

  it('a shop that has a role of its own with this code stops the migration, which changes nothing', async () => {
    const { id } = await shop();
    await db.query('INSERT INTO roles (tenant_id, code, name) VALUES ($1, $2, $3)', [id, ROLE, 'Vai trò riêng của shop']);
    const before = await effective();
    await expect(migrateWithRunLock(url, { stopBeforeHeld: false })).rejects.toThrow(/0064: a role with the code order_confirmer already exists/);
    expect((await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [NAME_0064])).rowCount).toBe(0);
    expect((await db.query("SELECT 1 FROM permissions WHERE code = 'orders.confirm' UNION ALL SELECT 1 FROM system_role_templates WHERE code = $1 UNION ALL SELECT 1 FROM dedicated_roles WHERE role_code = $1", [ROLE])).rowCount).toBe(0);
    expect(await effective()).toEqual(before);
    await db.query('DELETE FROM roles WHERE tenant_id = $1 AND code = $2', [id, ROLE]);
  }, 60_000);

  it('ROL-30 every shop gets the role with its one permission and without a member; nobody gains or loses a permission; a later shop has it from the start', async () => {
    const shops = [await shop([['shop_owner'], ['shop_admin'], ['shop_manager'], ['order_staff'], ['customer_service']]), await shop([['shop_manager', 'order_staff'], ['auditor'], ['finance_reviewer', 'live_host_assistant'], []])];
    const before = await effective();
    expect(before.length).toBeGreaterThanOrEqual(11);
    const permissions = async () => (await db.query<{ code: string }>('SELECT code FROM permissions ORDER BY code')).rows.map((r) => r.code);
    const known = await permissions();
    expect((await migrateWithRunLock(url, { stopBeforeHeld: false }))[0]).toBe(NAME_0064);
    expect(await effective()).toEqual(before);
    expect(await permissions()).toEqual([...known, 'orders.confirm', 'orders.change_request.approve'].sort()); // the second one comes from 0065
    const inEachShop = { name: 'Xác nhận đơn bằng tay / Manual order confirmer', system: true, permissions: ['orders.confirm'], members: 0 };
    expect(await roleOf(shops.map((s) => s.id))).toEqual(shops.map((s) => ({ shop: s.id, ...inEachShop })));
    expect((await db.query('SELECT 1 FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.tenant_id = t.id AND r.code = $1)', [ROLE])).rowCount).toBe(0);
    const later = await shop();
    expect(await roleOf([later.id])).toEqual([{ shop: later.id, ...inEachShop }]);
    expect(await migrateWithRunLock(url, { stopBeforeHeld: false })).toEqual([]);
  }, 60_000);

  it('the owner of such a shop then gives the role to a member who may change orders, also next to a carrier role', async () => {
    const { id, owner, memberships } = await shop([['shop_manager'], ['auditor']]);
    const give = async (membership: string, role: string) => {
      const c = await db.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [id, owner]);
        await c.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, id, $3 FROM roles WHERE tenant_id = $1 AND code = $4', [id, membership, owner, role]);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      } finally {
        c.release();
      }
    };
    await give(memberships[0]!, 'carrier_file_submitter');
    await give(memberships[0]!, ROLE);
    await expect(give(memberships[1]!, ROLE)).rejects.toMatchObject({ code: '23000' });
    const held = await db.query('SELECT r.code, m.exclusive_group AS "group" FROM tenant_member_roles m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id WHERE m.membership_id = $1 ORDER BY r.code', [memberships[0]]);
    expect(held.rows).toEqual([
      { code: 'carrier_file_submitter', group: 'carrier_duty' },
      { code: ROLE, group: 'order_confirmation' },
      { code: 'shop_manager', group: null },
    ]);
  }, 60_000);
});
