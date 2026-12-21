/**
 * The first shop and its owner on staging (docs/STAGING_RUNBOOK.md §6.1): `bootstrap-tenant.js`, on the disposable
 * PostgreSQL at the current schema, with the application's own key ring.
 *
 * BST-01 creates the shop and its owner through the platform's provisioning: every system role and its permissions,
 *        the owner as `shop_owner`, the audit records (`tenant.provisioned`, the Z-2 role record, `tenant.bootstrapped`)
 *        and an ACTIVE data key; the result holds the tenant id and the slug only.
 * BST-02 the owner logs in through the HTTP flow, starting with the required TOTP enrolment (privileged role).
 * BST-03 a taken slug is refused (SLUG_TAKEN) and nothing is written; a second run of the same command too.
 * BST-04 an e-mail that is already a user, in any case, is refused (EMAIL_TAKEN) and nothing is written.
 * BST-05 a database labelled `production`, or without a label, is refused (ENVIRONMENT) before anything is written.
 * BST-06 (bootstrap-tenant-args.test.ts, no database) the arguments.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapInTransaction, BootstrapRefused, bootstrapTenant, type BootstrapInput } from '../src/cli/bootstrap/bootstrap-tenant-core';
import { createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { KeyRing } from '../src/shared/infrastructure/security/key-ring';
import { adminPool, createHarness, login, type Harness } from './support/harness';

describe('bootstrap-tenant: the first shop and its owner (BST-01..05)', () => {
  let admin: pg.Pool;
  let h: Harness;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const fresh = (): BootstrapInput => {
    const sfx = randomBytes(4).toString('hex');
    return { slug: `bst-${sfx}`, name: `Shop đầu tiên ${sfx}`, ownerEmail: `owner.bst.${sfx}@example.test`, ownerName: `Chủ shop ${sfx}`, password: `Pw-${randomBytes(18).toString('base64url')}` };
  };
  const keys = () => h.app.get(KeyRing);
  /** Counted on this test's own keys only: other test files write to the same database at the same time. */
  const counts = async (i: BootstrapInput) =>
    (
      await admin.query<{ tenants: number; users: number; audit: number }>(
        `SELECT (SELECT count(*) FROM tenants WHERE slug = $1)::int AS tenants,
                (SELECT count(*) FROM users WHERE lower(email) = $2)::int AS users,
                (SELECT count(*) FROM audit_logs WHERE tenant_id IN (SELECT id FROM tenants WHERE slug = $1))::int AS audit`,
        [i.slug, i.ownerEmail],
      )
    ).rows[0]!;
  const refusedCode = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BootstrapRefused);
    return (err as BootstrapRefused).code;
  };

  it('BST-01/02 creates the shop and its owner as the application expects; the owner logs in (TOTP enrolment first)', async () => {
    const input = fresh();
    const result = await bootstrapTenant(admin, keys(), input);
    expect(Object.keys(result).sort()).toEqual(['slug', 'tenantId']);
    expect(result.slug).toBe(input.slug);
    const { tenantId } = result;

    const tenant = (await admin.query('SELECT slug, name, status FROM tenants WHERE id = $1', [tenantId])).rows;
    expect(tenant).toEqual([{ slug: input.slug, name: input.name, status: 'active' }]);

    // Every system role and its permissions, as the templates say.
    const roles = (
      await admin.query<{ missing_roles: number; missing_perms: number; extra_perms: number }>(
        `SELECT (SELECT count(*) FROM system_role_templates t WHERE NOT EXISTS (SELECT 1 FROM roles r WHERE r.tenant_id = $1 AND r.code = t.code AND r.is_system))::int AS missing_roles,
                (SELECT count(*) FROM system_role_template_permissions tp WHERE NOT EXISTS (
                   SELECT 1 FROM role_permissions rp JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id
                    WHERE rp.tenant_id = $1 AND r.code = tp.role_code AND rp.permission_code = tp.permission_code))::int AS missing_perms,
                ((SELECT count(*) FROM role_permissions WHERE tenant_id = $1) - (SELECT count(*) FROM system_role_template_permissions))::int AS extra_perms`,
        [tenantId],
      )
    ).rows[0]!;
    expect(roles).toEqual({ missing_roles: 0, missing_perms: 0, extra_perms: 0 });

    // The owner: one active user with the given (lower-cased) e-mail and name, the only member, as shop_owner.
    const owner = (
      await admin.query<{ id: string; email: string; display_name: string; status: string; totp_enabled: boolean }>(
        'SELECT id, email, display_name, status, totp_enabled FROM users WHERE email = $1',
        [input.ownerEmail],
      )
    ).rows;
    expect(owner).toEqual([expect.objectContaining({ email: input.ownerEmail, display_name: input.ownerName, status: 'active', totp_enabled: false })]);
    const members = (
      await admin.query<{ user_id: string; status: string; roles: string[] }>(
        `SELECT m.user_id, m.status, array_agg(r.code ORDER BY r.code) AS roles
           FROM tenant_members m JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
           JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
          WHERE m.tenant_id = $1 GROUP BY m.user_id, m.status`,
        [tenantId],
      )
    ).rows;
    expect(members).toEqual([{ user_id: owner[0]!.id, status: 'active', roles: ['shop_owner'] }]);
    const membershipId = (await admin.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1', [tenantId])).rows[0]!.id;

    // The audit: the provisioning's two records and the bootstrap's own, no actor, no e-mail or password.
    const audit = (
      await admin.query<{ action: string; actor_user_id: string | null; data: Record<string, unknown> }>(
        'SELECT action, actor_user_id, data FROM audit_logs WHERE tenant_id = $1 ORDER BY seq',
        [tenantId],
      )
    ).rows;
    expect(audit.map((a) => a.action).sort()).toEqual(['membership.roles_changed', 'tenant.bootstrapped', 'tenant.provisioned']);
    expect(audit.every((a) => a.actor_user_id === null)).toBe(true);
    expect(audit.find((a) => a.action === 'tenant.bootstrapped')!.data).toEqual({ via: 'bootstrap-tenant', principal: 'system:provisioning', ownerUserId: owner[0]!.id });
    const auditText = JSON.stringify(audit);
    expect(auditText).not.toContain(input.ownerEmail);
    expect(auditText).not.toContain(input.password);

    // The first data key, made by the application's key ring.
    const dataKeys = (await admin.query<{ status: string }>('SELECT status FROM tenant_data_keys WHERE tenant_id = $1', [tenantId])).rows;
    expect(dataKeys).toEqual([{ status: 'ACTIVE' }]);

    // BST-02: the owner signs in; the privileged role asks for TOTP enrolment first, then a session starts.
    const first = await h.http().post('/auth/login').send({ email: input.ownerEmail, password: input.password, tenant: input.slug });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('mfa_enrollment_required');
    const tokens = await login(h, { id: owner[0]!.id, email: input.ownerEmail, password: input.password, membershipId }, input.slug);
    expect(tokens.accessToken).toEqual(expect.any(String));
    const me = await h.http().get('/me').set({ Authorization: `Bearer ${tokens.accessToken}` });
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    // A wrong password is refused as any other.
    const wrong = await h.http().post('/auth/login').send({ email: input.ownerEmail, password: `${input.password}x`, tenant: input.slug });
    expect(wrong.status).toBe(401);
  });

  it('BST-03 a taken slug is refused and nothing is written; running the same command again is refused too', async () => {
    const input = fresh();
    await bootstrapTenant(admin, keys(), input);
    const before = await counts(input);
    expect(before).toEqual({ tenants: 1, users: 1, audit: 3 });
    expect(await refusedCode(bootstrapTenant(admin, keys(), input))).toBe('SLUG_TAKEN');
    const other = { ...fresh(), slug: input.slug };
    expect(await refusedCode(bootstrapTenant(admin, keys(), other))).toBe('SLUG_TAKEN');
    expect(await counts(input)).toEqual(before);
    expect((await counts(other)).users).toBe(0);
  });

  it('BST-04 an e-mail that is already a user, in any case, is refused and nothing is written', async () => {
    const input = fresh();
    await createUser(admin, { email: input.ownerEmail.toUpperCase(), displayName: 'Đã có', password: input.password });
    const before = await counts(input);
    expect(before).toEqual({ tenants: 0, users: 1, audit: 0 });
    const err = await bootstrapTenant(admin, keys(), input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BootstrapRefused);
    expect((err as BootstrapRefused).code).toBe('EMAIL_TAKEN');
    expect((err as Error).message).not.toContain(input.ownerEmail);
    expect(await counts(input)).toEqual(before);
  });

  it('BST-05 a database labelled production, or without a label, is refused before anything is written', async () => {
    // Inside a transaction that is rolled back, so the shared label is never changed for the other test files.
    for (const relabel of ["UPDATE deployment_environment SET environment = 'production'", 'DELETE FROM deployment_environment']) {
      const input = fresh();
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query(relabel);
        expect(await refusedCode(bootstrapInTransaction(c, input))).toBe('ENVIRONMENT');
        const written = (
          await c.query<{ n: number }>('SELECT ((SELECT count(*) FROM tenants WHERE slug = $1) + (SELECT count(*) FROM users WHERE email = $2))::int AS n', [input.slug, input.ownerEmail])
        ).rows[0]!.n;
        expect(written).toBe(0);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    }
    expect((await admin.query<{ environment: string }>('SELECT environment FROM deployment_environment')).rows).toHaveLength(1);
  });
});
