import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * ROL-36 (ADR-016 §3.6, Z-2; migration 0054): a role change made by the system, by tenant provisioning, the seed or a
 * migration, writes an audit event with a fixed reason code and a distinct system principal, with no user id set or
 * borrowed, naming the tenant opening, seed run or migration behind it.
 */
describe('audit of role changes made by the system (ROL-36)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'sra');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const user = async (name: string) => {
    const sfx = randomBytes(3).toString('hex');
    return createUser(admin, { email: `${name}.${sfx}@example.test`, displayName: `${name} ${sfx}`, password: `Pw-${randomBytes(9).toString('base64url')}` });
  };
  type Row = { actor_user_id: string | null; action: string; entity_id: string; data: Record<string, unknown> };
  const events = async (tenantId: string) =>
    (await admin.query<Row>("SELECT actor_user_id, action, entity_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'membership.roles_changed' ORDER BY seq", [tenantId])).rows;

  it('ROL-36 opening a tenant: the owner role is audited as system:provisioning / TENANT_PROVISIONED, naming the tenant, with no actor and no user id in the event', async () => {
    const ownerId = await user('opener');
    const slug = `sys-${randomUUID().slice(0, 8)}`;
    const tenantId = await provisionTenant(admin, { slug, name: 'Shop hệ thống', ownerUserId: ownerId });
    const ev = await events(tenantId);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actor_user_id: null, action: 'membership.roles_changed', data: { principal: 'system:provisioning', reasonCode: 'TENANT_PROVISIONED', source: `tenant:${slug}`, before: [], after: ['shop_owner'] } });
    expect(JSON.stringify(ev[0]!.data)).not.toContain(ownerId); // no user id in the role-change event
    const membership = (await admin.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2', [tenantId, ownerId])).rows[0]!.id;
    expect(ev[0]!.entity_id).toBe(membership);
    const opened = (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'tenant.provisioned'", [tenantId])).rows;
    expect(opened).toEqual([{ data: expect.objectContaining({ slug, principal: 'system:provisioning', reasonCode: 'TENANT_PROVISIONED' }) }]);
  });

  it('ROL-36 adding a member: the platform path is PLATFORM_MEMBER_ADDED, the seed path is system:seed / SEED naming its run; the older membership.created event is kept', async () => {
    const slug = `sys-${randomUUID().slice(0, 8)}`;
    const tenantId = await provisionTenant(admin, { slug, name: 'Shop thêm', ownerUserId: await user('owner') });
    const plain = await addMember(admin, { tenantId, userId: await user('plain'), roleCodes: ['order_staff'] });
    const run = `seed:${randomUUID()}`;
    const seeded = await addMember(admin, { tenantId, userId: await user('seeded'), roleCodes: ['shop_manager', 'auditor'], change: { principal: 'system:seed', reasonCode: 'SEED', source: run } });
    const ev = (await events(tenantId)).filter((e) => e.entity_id === plain || e.entity_id === seeded);
    expect(ev).toEqual([
      expect.objectContaining({ actor_user_id: null, entity_id: plain, data: { principal: 'system:provisioning', reasonCode: 'PLATFORM_MEMBER_ADDED', source: 'platform:add-member', before: [], after: ['order_staff'] } }),
      expect.objectContaining({ actor_user_id: null, entity_id: seeded, data: { principal: 'system:seed', reasonCode: 'SEED', source: run, before: [], after: ['shop_manager', 'auditor'] } }),
    ]);
    const created = (await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'membership.created' AND entity_id IN ($2, $3)", [tenantId, plain, seeded])).rowCount;
    expect(created).toBe(2);
  });

  it('ROL-36 a system event is distinct from a person\'s: the person\'s carries the actor and a reason and no principal; the system one carries a principal and no actor', async () => {
    const member = await user('target');
    const membershipId = await addMember(admin, { tenantId: world.a.id, userId: member, roleCodes: ['order_staff'] });
    const r = await h.http().put(`/members/${membershipId}/roles`).set(bearer(owner)).send({ roles: ['order_staff', 'auditor'], reason: 'cần xem nhật ký' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const forMember = (await events(world.a.id)).filter((e) => e.entity_id === membershipId);
    expect(forMember).toHaveLength(2);
    const [system, person] = forMember;
    expect(system).toMatchObject({ actor_user_id: null, data: { principal: 'system:provisioning' } });
    expect(person!.actor_user_id).toBe(world.a.owner.id);
    expect(person!.data).toMatchObject({ reason: 'cần xem nhật ký', after: expect.arrayContaining(['auditor']) });
    expect(person!.data).not.toHaveProperty('principal');
    expect(system!.data).not.toHaveProperty('reason');
    // The chain, with these events in it, still verifies.
    const v = await h.http().get('/audit-logs/verify').set(bearer(owner));
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ ok: true });
  });

  it('ROL-36 the migration path: the helper accepts a MIGRATION_<name> reason with system:migration and names the file; unknown principals, mismatched pairs, bad codes and a missing source are refused', async () => {
    const tenantId = world.a.id;
    const membership = (await admin.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1 LIMIT 1', [tenantId])).rows[0]!.id;
    const call = (principal: string, reason: string, source: string | null) =>
      admin.query('SELECT system_role_change_audit($1, $2, $3, $4, $5, $6, $7)', [tenantId, membership, principal, reason, source, ['a'], ['b']]);
    await call('system:migration', 'MIGRATION_0099_example', 'migration:0099_example.sql');
    const last = (await events(tenantId)).at(-1)!;
    expect(last).toMatchObject({ actor_user_id: null, data: { principal: 'system:migration', reasonCode: 'MIGRATION_0099_example', source: 'migration:0099_example.sql', before: ['a'], after: ['b'] } });
    await expect(call('system:somebody', 'SEED', 's')).rejects.toMatchObject({ code: '23000' });
    await expect(call('system:seed', 'MIGRATION_0099_example', 's')).rejects.toMatchObject({ code: '23000' });
    await expect(call('system:migration', 'SEED', 's')).rejects.toMatchObject({ code: '23000' });
    await expect(call('system:migration', 'MIGRATION_', 's')).rejects.toMatchObject({ code: '23000' });
    await expect(call('system:seed', 'SEED', null)).rejects.toMatchObject({ code: '23000' });
    // A NULL principal or reason code is refused too (a NULL would otherwise slip through a NOT IN or a NOT (...) test).
    await expect(admin.query('SELECT system_role_change_audit($1, $2, NULL, $3, $4, $5, $6)', [tenantId, membership, 'SEED', 's', ['a'], ['b']])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('SELECT system_role_change_audit($1, $2, $3, NULL, $4, $5, $6)', [tenantId, membership, 'system:seed', 's', ['a'], ['b']])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('SELECT system_role_change_audit(NULL, $1, $2, $3, $4, $5, $6)', [membership, 'system:seed', 'SEED', 's', ['a'], ['b']])).rejects.toMatchObject({ code: '23000' });
    await expect(call('system:seed', 'SEED', '   ')).rejects.toMatchObject({ code: '23000' });
    expect((await events(tenantId)).at(-1)).toEqual(last); // nothing written by the refusals
  });
});
