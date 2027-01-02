/**
 * ROL-01, the migration side (ADR-016 O-15, A-1; Phase 11 step 11.B.2): on a disposable database of its own, migrated
 * to 0041 with 0042 held for this file (extraHeld can only add a hold), tenants with members exist before 0042. After
 * 0042 every tenant has the three dedicated roles with no member, and no membership's effective permissions changed.
 * A tenant that already has a role with a dedicated code stops the migration, which changes nothing.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { POLICY_KEYS } from '../src/modules/policies/domain/policies';
import { addMember, createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';

const NAME_0042 = '0042_dedicated_carrier_roles.sql';
/** The reviewed file. If 0042 changes, this hash (and the review) must change with it. */
const SHA_0042 = '716ac01811949cf0109083a70e24eae49cdcbb8231c9e3c3326430bb1093ebda';
const HOLD_0042 = [{ name: NAME_0042, sha256: SHA_0042, reason: 'ROL-01: stop before 0042 to take the snapshot' }];
const DEDICATED = ['carrier_file_submitter', 'carrier_outcome_resolver', 'carrier_reconciliation_resolver'];

describe('migration 0042: the dedicated carrier roles reach existing tenants and change nobody (ROL-01)', () => {
  const name = `lsc_test_m0042_${randomBytes(6).toString('hex')}`;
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
  /** Every membership's effective permissions, as the application computes them (through its roles). */
  const effective = async () =>
    (
      await db.query<{ membership: string; perms: string[] }>(
        `SELECT m.id AS membership, coalesce(array_agg(DISTINCT rp.permission_code ORDER BY rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS perms
           FROM tenant_members m
           LEFT JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
           LEFT JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
            AND rp.permission_code <> 'shipments.reconciliation.report_late_success' -- 0053 (12c) deliberately adds it to shop_owner and shop_manager; it is not part of what 0042 may change
          GROUP BY m.id ORDER BY m.id`,
      )
    ).rows;

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${name}`);
    const u = new URL(inject('adminUrl'));
    u.pathname = `/${name}`;
    url = u.toString();
    const applied = await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: HOLD_0042 });
    expect(applied.at(-1)).toBe('0041_one_live_submission_per_order.sql');
    db = new pg.Pool({ connectionString: url, max: 2 });
  }, 180_000);
  afterAll(async () => {
    await db?.end();
    await dropDatabase(name);
  });

  const tenant = async (roles: string[][]) => {
    const sfx = randomBytes(3).toString('hex');
    const owner = await createUser(db, { email: `o.${sfx}@example.test`, displayName: 'o', password: 'Pw-x-123456' });
    const id = await provisionTenant(db, { slug: `m42-${sfx}`, name: `m42 ${sfx}`, ownerUserId: owner });
    for (const [n, r] of roles.entries()) {
      const user = await createUser(db, { email: `m${n}.${sfx}@example.test`, displayName: 'm', password: 'Pw-x-123456' });
      await addMember(db, { tenantId: id, userId: user, roleCodes: r, schemaBefore0054: true });
    }
    return id;
  };

  it('a role with a dedicated code in a tenant stops the migration, which changes nothing', async () => {
    const id = await tenant([]);
    await db.query("INSERT INTO roles (tenant_id, code, name) VALUES ($1, 'carrier_file_submitter', 'custom')", [id]);
    await expect(migrateWithRunLock(url, { stopBeforeHeld: false })).rejects.toThrow(/0042: a role with a dedicated carrier role code already exists/);
    expect((await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [NAME_0042])).rowCount).toBe(0);
    expect((await db.query("SELECT to_regclass('public.dedicated_roles') AS t")).rows[0].t).toBeNull();
    await db.query("DELETE FROM roles WHERE tenant_id = $1 AND code = 'carrier_file_submitter'", [id]);
  }, 60_000);

  it('after 0042 every tenant has the three roles with no member, and no membership gained or lost a permission', async () => {
    await tenant([['order_staff'], ['shop_manager'], ['shop_admin', 'auditor'], ['customer_service']]);
    await tenant([['shop_manager', 'order_staff'], ['finance_reviewer']]);
    const before = await effective();
    expect(before.length).toBeGreaterThanOrEqual(8);
    // 0042, then exactly the later files of the repository at this commit (0043 to 0071, 11.B.3 to step 13.F); update with each new file.
    expect(await migrateWithRunLock(url, { stopBeforeHeld: false })).toEqual([NAME_0042, '0043_step_up_challenges.sql', '0044_submission_channel.sql', '0045_import_operator_block.sql', '0046_file_b_placeholder_rows.sql', '0047_file_b_completion.sql', '0048_r12_marker_grant.sql', '0049_lookup_schedule.sql', '0050_carrier_resolutions.sql', '0051_carrier_result_exceptions.sql', '0052_order_holds.sql', '0053_report_late_success_permission.sql', '0054_system_role_change_audit.sql', '0055_late_waybill_adoptions.sql', '0056_payment_reject_sod.sql', '0057_comment_redaction_final.sql', '0058_outbox_trace_id.sql', '0059_replay_and_worker_health.sql', '0060_erased_customer_guard.sql', '0061_reseal_order_address.sql', '0062_policy_heads.sql', '0063_order_content_version.sql', '0064_order_confirmer_role.sql', '0065_order_change_requests.sql', '0066_order_cancellations.sql', '0067_later_orders.sql', '0068_order_lists.sql', '0069_job_schedules.sql', '0070_cod_exception_closing.sql', '0071_import_block_warnings.sql']);
    expect(await effective()).toEqual(before);
    // CNF-26: 0062 gave every shop that already existed the head of every policy.
    const heads = (await db.query<{ keys: string[] }>('SELECT array_agg(key ORDER BY key) AS keys FROM tenants t LEFT JOIN policy_heads h ON h.tenant_id = t.id GROUP BY t.id')).rows;
    expect(heads.length).toBeGreaterThanOrEqual(2);
    for (const h of heads) expect(h.keys).toEqual([...POLICY_KEYS].sort());
    // 0053 (12c) on the tenants that already existed: the report permission is on exactly their shop_owner and shop_manager system roles.
    const holders = (
      await db.query<{ code: string; n: number }>(
        "SELECT r.code, count(*)::int AS n FROM role_permissions rp JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id WHERE rp.permission_code = 'shipments.reconciliation.report_late_success' AND r.is_system GROUP BY r.code ORDER BY r.code",
      )
    ).rows;
    const tenantCount = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0]!.n;
    expect(holders).toEqual([
      { code: 'shop_manager', n: tenantCount },
      { code: 'shop_owner', n: tenantCount },
    ]);
    const perTenant = (
      await db.query<{ tenant_id: string; codes: string[]; members: number }>(
        `SELECT t.id AS tenant_id, array_agg(r.code ORDER BY r.code) AS codes,
                (SELECT count(*)::int FROM tenant_member_roles mr JOIN roles r2 ON r2.tenant_id = mr.tenant_id AND r2.id = mr.role_id WHERE mr.tenant_id = t.id AND r2.code = ANY($1)) AS members
           FROM tenants t JOIN roles r ON r.tenant_id = t.id AND r.code = ANY($1) GROUP BY t.id`,
        [DEDICATED],
      )
    ).rows;
    const tenants = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0]!.n;
    expect(perTenant).toHaveLength(tenants);
    for (const t of perTenant) expect(t).toMatchObject({ codes: DEDICATED, members: 0 });
    // A tenant provisioned afterwards gets them too (ROL-07).
    const later = await tenant([]);
    expect((await db.query('SELECT count(*)::int AS n FROM roles WHERE tenant_id = $1 AND code = ANY($2)', [later, DEDICATED])).rows[0].n).toBe(3);
  }, 120_000);
});
