import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { createUser, provisionTenant } from '../../src/modules/tenancy/infrastructure/provisioning';
import { addShopMember, type TestUser } from './world';

/** The tenant of the operations centre (ADR-005). There is one in a database, and the test files share the database: the first one makes it. */
export async function platformTenant(admin: pg.Pool): Promise<{ id: string; slug: string }> {
  const c = await admin.connect();
  try {
    await c.query("SELECT pg_advisory_lock(hashtext('test: platform tenant'))");
    const existing = (await c.query<{ id: string; slug: string }>("SELECT id, slug FROM tenants WHERE kind = 'platform'")).rows[0];
    if (existing) return existing;
    const sfx = randomBytes(3).toString('hex');
    const ownerUserId = await createUser(c, { email: `platform-owner.${sfx}@example.test`, displayName: 'Platform owner', password: `Pw-${randomBytes(9).toString('base64url')}` });
    const id = await provisionTenant(c, { slug: `platform-${sfx}`, name: 'LSC Operations Center', ownerUserId });
    await c.query('SELECT platform_mark_platform_tenant($1)', [id]);
    return { id, slug: `platform-${sfx}` };
  } finally {
    await c.query("SELECT pg_advisory_unlock(hashtext('test: platform tenant'))").finally(() => c.release());
  }
}

/** A member of the operations centre. Only an operator can be assigned to a shop, and only an operations admin assigns one. */
export async function platformUser(admin: pg.Pool, platformId: string, label: string, opts: { operator: boolean; opsAdmin: boolean }): Promise<TestUser> {
  const user = await addShopMember(admin, platformId, label, ['auditor']);
  if (opts.operator) await admin.query('SELECT platform_register_operator($1, $2)', [user.id, opts.opsAdmin]);
  return user;
}
