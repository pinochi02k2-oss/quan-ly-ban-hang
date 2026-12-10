import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { adminPool } from './support/harness';
import { createWorld, type World } from './support/world';

/** Tables that intentionally have no tenant_id. Any new table must be added here or be tenant-scoped. */
const GLOBAL_TABLES = [
  'admin_provinces',
  'admin_unit_datasets',
  'admin_wards',
  'carrier_area_mappings',
  'carrier_status_mappings',
  'carrier_templates',
  'dedicated_role_permissions',
  'dedicated_roles',
  'delegable_scopes',
  'deployment_environment',
  'operator_role_permissions',
  'operator_roles',
  'permissions',
  'integration_readiness',
  'platform_operators',
  'schema_migrations',
  'sim_guard_probe',
  'subscription_plans',
  'system_role_template_permissions',
  'system_role_templates',
  'tenants',
  'users',
];

describe('database row-level security', () => {
  let admin: pg.Pool;
  let app: pg.Client;
  let world: World;
  let tenantTables: string[];

  const asTenant = async <T>(tenantId: string | null, fn: () => Promise<T>, userId = ''): Promise<T> => {
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId ?? '', userId]);
      return await fn();
    } finally {
      await app.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rls');
    app = new pg.Client({ connectionString: inject('appUrl') });
    await app.connect();
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
    );
    tenantTables = rows.map((r) => r.table_name).filter((t) => !GLOBAL_TABLES.includes(t));
  });
  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  it('the runtime role is not superuser, cannot bypass RLS and owns no tables', async () => {
    const role = (await admin.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'lsc_app'")).rows[0];
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await admin.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'lsc_app'");
    expect(owned.rowCount).toBe(0);
  });

  it('schema public: the runtime role may use it but not create in it, and PUBLIC may not create in it', async () => {
    const runtime = await admin.query(
      "SELECT has_schema_privilege('lsc_app', 'public', 'USAGE') AS usage, has_schema_privilege('lsc_app', 'public', 'CREATE') AS \"create\"",
    );
    expect(runtime.rows[0]).toEqual({ usage: true, create: false });
    // PUBLIC is not a role: its entry in the schema ACL has grantee 0. A NULL ACL means the built-in default.
    const everyone = await admin.query(
      `SELECT EXISTS (SELECT 1 FROM aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'CREATE') AS "create"
         FROM pg_namespace n WHERE n.nspname = 'public'`,
    );
    expect(everyone.rows).toEqual([{ create: false }]);
  });

  it('every non-global table is tenant-scoped with RLS enabled and an lsc_app policy', async () => {
    expect(tenantTables.length).toBeGreaterThanOrEqual(7);
    for (const t of tenantTables) {
      const col = await admin.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'tenant_id' AND is_nullable = 'NO'`,
        [t],
      );
      expect(col.rowCount, `${t} must have tenant_id NOT NULL`).toBe(1);
      const rls = await admin.query('SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass', [t]);
      expect(rls.rows[0].relrowsecurity, `${t} must have RLS enabled`).toBe(true);
      const pol = await admin.query("SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = $1 AND 'lsc_app' = ANY(roles)", [t]);
      expect(pol.rowCount, `${t} must have a policy for lsc_app`).toBeGreaterThan(0);
    }
    for (const t of ['tenants', 'users']) {
      const rls = await admin.query('SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass', [t]);
      expect(rls.rows[0].relrowsecurity, `${t} must have RLS enabled`).toBe(true);
    }
  });

  it('ADR-004: no function body still references a pre-rename table name', async () => {
    const { rows } = await admin.query<{ proname: string }>(
      `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
          AND prosrc ~ '\m(memberships|membership_roles|audit_events|outbox)\M'`,
    );
    expect(rows.map((r) => r.proname)).toEqual([]);
  });

  it('platform-only tables are not readable by the runtime role', async () => {
    for (const t of ['schema_migrations', 'system_role_templates', 'system_role_template_permissions']) {
      const r = await admin.query("SELECT has_table_privilege('lsc_app', $1, 'SELECT') AS ok", [t]);
      expect(r.rows[0].ok, t).toBe(false);
    }
  });

  it('without a tenant context every tenant table, tenants and users return zero rows', async () => {
    await asTenant(null, async () => {
      for (const t of [...tenantTables, 'tenants']) {
        const r = await app.query(`SELECT count(*)::int AS n FROM ${t}`);
        expect(r.rows[0].n, t).toBe(0);
      }
      expect((await app.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
    });
  });

  it('with tenant A context only tenant A rows are visible', async () => {
    await asTenant(world.a.id, async () => {
      for (const t of tenantTables) {
        const r = await app.query(`SELECT DISTINCT tenant_id FROM ${t}`);
        for (const row of r.rows) expect(row.tenant_id, t).toBe(world.a.id);
      }
      const tenants = await app.query('SELECT id FROM tenants');
      expect(tenants.rows).toEqual([{ id: world.a.id }]);
      const users = (await app.query('SELECT id FROM users')).rows.map((r) => r.id).sort();
      expect(users).toEqual([world.a.owner.id, world.a.staff.id, world.a.admin.id].sort());
    });
  });

  it('cannot insert or move rows into another tenant (WITH CHECK)', async () => {
    await asTenant(world.a.id, async () => {
      await expect(app.query("INSERT INTO roles (tenant_id, code, name) VALUES ($1, 'sneaky', 'x')", [world.b.id])).rejects.toMatchObject({ code: '42501' });
    });
    await asTenant(world.a.id, async () => {
      await expect(app.query("UPDATE roles SET tenant_id = $1 WHERE code = 'auditor'", [world.b.id])).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('cannot update or delete tenant B rows from tenant A (silently matches nothing)', async () => {
    await asTenant(world.a.id, async () => {
      expect((await app.query("UPDATE tenant_members SET status = 'disabled' WHERE tenant_id = $1", [world.b.id])).rowCount).toBe(0);
      expect((await app.query('DELETE FROM tenant_member_roles WHERE tenant_id = $1', [world.b.id])).rowCount).toBe(0);
    });
  });

  it('secret columns are not readable by the runtime role', async () => {
    await asTenant(world.a.id, async () => {
      await expect(app.query('SELECT password_hash FROM users')).rejects.toMatchObject({ code: '42501' });
    }, world.a.owner.id);
    await asTenant(world.a.id, async () => {
      await expect(app.query('SELECT totp_secret_enc FROM users')).rejects.toMatchObject({ code: '42501' });
    }, world.a.owner.id);
    await asTenant(world.a.id, async () => {
      await expect(app.query('SELECT auth_user_totp_secret($1)', [world.a.staff.id])).rejects.toMatchObject({ code: '42501' });
    }, world.a.owner.id);
  });

  it('composite foreign keys reject cross-tenant references even for the admin connection', async () => {
    const bRole = world.bEntities.role[0];
    await expect(
      admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, world.a.staff.membershipId, bRole]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('tenant context is transaction-local and never leaks to the next transaction on the same connection', async () => {
    await app.query('BEGIN');
    await app.query("SELECT set_config('app.tenant_id', $1, true)", [world.a.id]);
    expect((await app.query('SELECT count(*)::int AS n FROM tenant_members')).rows[0].n).toBe(3);
    await app.query('COMMIT');
    expect((await app.query('SELECT count(*)::int AS n FROM tenant_members')).rows[0].n).toBe(0);
  });
});
