import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { adminPool } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Every function the runtime role may call, each through a direct grant. Add one here together with the
 * GRANT in its migration, and only if the runtime role really needs it.
 */
const APP_EXECUTABLE = [
  'public.app_current_tenant()',
  'public.app_current_user()',
  'public.audit_event_hash(text, uuid, bigint, timestamp with time zone, uuid, text, text, text, jsonb)',
  'public.audit_verify_chain(uuid)',
  'public.auth_find_membership(uuid, text)',
  'public.auth_find_user_by_email(text)',
  'public.auth_operator_access(uuid, uuid, uuid)',
  'public.auth_rotate_refresh_token(text, text, integer)',
  'public.auth_user_totp_secret(uuid)',
  'public.credential_reveal(uuid, text)',
  // Called by the SECURITY INVOKER triggers carrier_batch_results_placeholder_guard and order_export_versions_file_b_guard (0046).
  'public.file_b_starter_refusal(uuid, uuid, uuid)',
  'public.ops_operator_shops()',
  'public.ops_shop_summaries()',
  // The key rotation of a ship-to (0061), as the application itself: SECURITY INVOKER, under row security.
  'public.orders_reseal_address(uuid, text, text)',
  'public.outbox_claim(integer, integer)',
  'public.outbox_complete(uuid)',
  'public.outbox_dead(uuid, text)',
  'public.outbox_dead(uuid, text, integer)',
  'public.outbox_fail(uuid, text, integer, integer)',
  'public.outbox_reopen(uuid, integer)',
  'public.outbox_replay(uuid)',
  'public.outbox_schedule_lookups()',
  'public.replay_operator_access(uuid)',
  // Called by the SECURITY INVOKER trigger shipments_guard, so it runs with the application's privileges.
  'public.shipment_transition_allowed(text, text)',
  'public.webhook_resolve_social_account(text, text)',
  'public.worker_health()',
];

/** The rest of the project's functions. Every migration that adds a function adds it to one of the lists. */
const NOT_APP_EXECUTABLE = [
  'public.ai_review_items_guard()',
  'public.approval_decisions_guard()',
  'public.attach_simulation_guard(regclass)',
  'public.audit_events_chain()',
  'public.automation_policies_guard()',
  'public.carrier_batch_results_channel_guard()',
  'public.carrier_batch_results_completion_guard()',
  'public.carrier_batch_results_duplicate_seen_guard()',
  'public.carrier_reconciliation_requests_guard()',
  'public.carrier_reconciliation_requests_open_guard()',
  'public.carrier_result_resolutions_guard()',
  'public.carrier_batch_results_file_b_guard()',
  'public.carrier_batch_results_guard()',
  'public.carrier_batch_results_hold_guard()',
  'public.carrier_batch_results_adopted_waybill_guard()', // 0055
  'public.exception_closing_guard()', // 0070
  'public.import_block_warnings_guard()', // 0071
  'public.shipments_adoption_guard()', // 0055
  'public.order_hold_events_keep_check()', // 0055
  'public.late_waybill_adoptions_commit_check()', // 0055
  'public.late_waybill_adoptions_guard()', // 0055
  'public.order_holds_guard()',
  'public.carrier_batch_results_placeholder_guard()',
  'public.carrier_result_imports_operator_block()',
  'public.customer_not_erased()', // 0060
  'public.customers_erasure_final()',
  'public.followup_attempts_only_while_active()',
  'public.forbid_mutation()',
  'public.forbid_simulated_in_production()',
  'public.message_templates_guard()',
  'public.messages_guard()',
  'public.notifications_guard()',
  'public.order_approval_requests_guard()',
  'public.later_orders_guard()', // 0067
  'public.order_change_request_events_guard()', // 0065
  'public.order_change_requests_guard()', // 0065
  'public.order_export_versions_channel_guard()',
  'public.order_export_versions_file_b_guard()',
  'public.order_export_versions_guard()',
  'public.payment_transactions_guard()',
  'public.payment_transactions_refund_cap()',
  'public.plan_limit(uuid, text)',
  'public.plan_limit_channels()',
  'public.plan_limit_seats()',
  'public.platform_mark_platform_tenant(uuid)',
  'public.platform_provision_tenant(text, text, uuid)',
  'public.platform_register_operator(uuid, boolean)',
  'public.redaction_once()',
  'public.role_permissions_dedicated_guard()',
  'public.roles_dedicated_guard()',
  'public.service_authorizations_check_scopes()',
  'public.service_authorizations_guard()',
  'public.service_authorizations_serialise()',
  'public.shipment_followups_guard()',
  'public.shipments_guard()',
  'public.step_up_challenges_guard()',
  'public.system_role_change_audit(uuid, uuid, text, text, text, text[], text[])',
  'public.tenant_data_keys_guard()',
  'public.tenant_member_roles_dedicated_guard()',
  'public.tenants_default_subscription()',
  'public.tenants_policy_heads()', // 0062
  'public.order_items_content()', // 0063
  'public.order_items_counted()', // 0063
  'public.orders_content_version()', // 0063
  'public.usage_meter_ai()',
  'public.usage_meter_message()',
  'public.usage_meter_order()',
  'public.usage_record(uuid, text, text)',
];

type FunctionPrivileges = {
  signature: string;
  effective: boolean;
  viaPublic: boolean;
  direct: boolean;
  viaRole: boolean;
  viaOwnership: boolean;
  grantable: boolean;
  extension: string | null;
};

const ACL = "aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.privilege_type = 'EXECUTE'";

/** Every function in schema public, whoever created it, with each source of lsc_app's EXECUTE. */
const CATALOG = `
  SELECT format('public.%I(%s)', p.proname, oidvectortypes(p.proargtypes)) AS signature,
         has_function_privilege(r.oid, p.oid, 'EXECUTE') AS effective,
         EXISTS (SELECT 1 FROM ${ACL} AND a.grantee = 0) AS "viaPublic",
         EXISTS (SELECT 1 FROM ${ACL} AND a.grantee = r.oid) AS direct,
         EXISTS (SELECT 1 FROM ${ACL}
                    AND CASE WHEN a.grantee IN (0, r.oid) THEN false ELSE pg_has_role(r.oid, a.grantee, 'MEMBER') END) AS "viaRole",
         pg_has_role(r.oid, p.proowner, 'MEMBER') AS "viaOwnership",
         EXISTS (SELECT 1 FROM ${ACL} AND a.grantee = r.oid AND a.is_grantable) AS grantable,
         (SELECT e.extname FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
           WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
             AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e') AS extension
    FROM pg_proc p CROSS JOIN pg_roles r
   WHERE p.pronamespace = 'public'::regnamespace AND r.rolname = 'lsc_app'`;

/** SECURITY DEFINER trigger functions (0036, and 0062 where marked): the columns each reads from NEW and its real trigger event. */
const DEFINER_TRIGGERS = [
  ['tenants_default_subscription', 'id uuid', 'AFTER INSERT'],
  ['tenants_policy_heads', 'id uuid', 'AFTER INSERT'], // 0062
  ['usage_meter_order', 'tenant_id uuid, id uuid', 'AFTER INSERT'],
  ['usage_meter_message', 'tenant_id uuid, id uuid, status text', 'AFTER UPDATE OF status'],
  ['usage_meter_ai', 'tenant_id uuid, id uuid, outcome text', 'AFTER INSERT'],
  ['plan_limit_seats', 'tenant_id uuid, id uuid, status text', 'BEFORE INSERT OR UPDATE OF status'],
  ['plan_limit_channels', 'tenant_id uuid, id uuid, status text', 'BEFORE INSERT OR UPDATE OF status'],
] as const;

/** The exact refusal: 42501 alone could also come from RLS or from creating the temporary table. */
const refused = (fn: string) => ({ code: '42501', message: `permission denied for function ${fn}` });

describe('database function privileges', () => {
  let admin: pg.Pool;
  let app: pg.Client;
  let world: World;
  let functions: FunctionPrivileges[];

  const signaturesWhere = (keep: (f: FunctionPrivileges) => boolean): string[] => functions.filter(keep).map((f) => f.signature).sort();

  const beginAsTenantA = async (): Promise<void> => {
    await app.query('BEGIN');
    await app.query("SELECT set_config('app.tenant_id', $1, true)", [world.a.id]);
  };

  /** Runs as the application of tenant A and commits whatever the database lets through. */
  const asTenantA = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      await beginAsTenantA();
      const result = await fn();
      await app.query('COMMIT');
      return result;
    } catch (err) {
      await app.query('ROLLBACK');
      throw err;
    }
  };

  const usageOfB = async (): Promise<number> =>
    (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM usage_records WHERE tenant_id = $1', [world.b.id])).rows[0]!.n;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fnpriv');
    app = new pg.Client({ connectionString: inject('appUrl') });
    await app.connect();
    functions = (await admin.query<FunctionPrivileges>(CATALOG)).rows;
  });
  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  it('RLS-11: schema public holds exactly the inventoried functions, none from elsewhere', () => {
    const inventory = [...APP_EXECUTABLE, ...NOT_APP_EXECUTABLE];
    const unknown = functions.filter((f) => !inventory.includes(f.signature)).map((f) => ({ signature: f.signature, extension: f.extension }));
    expect(unknown).toEqual([]);
    expect(signaturesWhere(() => true)).toEqual([...inventory].sort());
  });

  it('RLS-11: no function in schema public is executable by PUBLIC', () => {
    expect(signaturesWhere((f) => f.viaPublic)).toEqual([]);
  });

  it('RLS-11: the runtime role executes exactly the listed functions, each by a direct grant', () => {
    expect(signaturesWhere((f) => f.effective)).toEqual([...APP_EXECUTABLE].sort());
    expect(signaturesWhere((f) => f.direct)).toEqual([...APP_EXECUTABLE].sort());
  });

  it('RLS-11: the runtime role gets nothing through membership or ownership and cannot grant on', async () => {
    expect(signaturesWhere((f) => f.viaRole)).toEqual([]);
    expect(signaturesWhere((f) => f.viaOwnership)).toEqual([]);
    expect(signaturesWhere((f) => f.grantable)).toEqual([]);
    const memberships = await admin.query("SELECT roleid::regrole::text AS role FROM pg_auth_members WHERE member = 'lsc_app'::regrole");
    expect(memberships.rows).toEqual([]);
  });

  it('RLS-11: negative control, a function created without a REVOKE is detected as executable by PUBLIC', async () => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("CREATE FUNCTION public.privilege_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'");
      const { rows } = await c.query<FunctionPrivileges>(CATALOG);
      expect(rows.find((f) => f.signature === 'public.privilege_probe()')).toMatchObject({ viaPublic: true, effective: true, direct: false });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('RLS-12: the application cannot meter usage for another tenant by calling usage_record', async () => {
    const before = await usageOfB();
    await expect(
      asTenantA(() => app.query("SELECT usage_record($1, 'AI_REQUEST', 'forged:direct')", [world.b.id])),
    ).rejects.toMatchObject(refused('usage_record'));
    expect(await usageOfB()).toBe(before);
  });

  it("RLS-12: the application cannot read another tenant's plan limit", async () => {
    await expect(asTenantA(() => app.query("SELECT plan_limit($1, 'staff_seats')", [world.b.id]))).rejects.toMatchObject(refused('plan_limit'));
  });

  it('RLS-12: a temporary table cannot be used to meter usage for another tenant', async () => {
    const before = await usageOfB();
    const attempt = asTenantA(async () => {
      await app.query('CREATE TEMP TABLE forged (tenant_id uuid, id uuid, outcome text) ON COMMIT DROP');
      await app.query('CREATE TRIGGER forged AFTER INSERT ON forged FOR EACH ROW EXECUTE FUNCTION usage_meter_ai()');
      await app.query("INSERT INTO forged VALUES ($1, gen_random_uuid(), 'FORGED')", [world.b.id]);
    });
    const outcome = await attempt.then(
      () => 'accepted',
      (err: { code?: string; message?: string }) => ({ code: err.code, message: err.message }),
    );
    expect({ outcome, forgedRows: (await usageOfB()) - before }).toEqual({ outcome: refused('usage_meter_ai'), forgedRows: 0 });
  });

  it.each(DEFINER_TRIGGERS)('RLS-12: the application cannot attach %s to its own table', async (fn, columns, event) => {
    const createTable = `CREATE TEMP TABLE probe (${columns}) ON COMMIT DROP`;
    const createTrigger = `CREATE TRIGGER probe ${event} ON probe FOR EACH ROW EXECUTE FUNCTION ${fn}()`;

    // Positive control: the same statements are valid, so only the privilege can refuse them.
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(createTable);
      await c.query(createTrigger);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }

    try {
      await beginAsTenantA();
      await app.query(createTable); // must succeed (PUBLIC has TEMPORARY)
      await expect(app.query(createTrigger)).rejects.toMatchObject(refused(fn));
    } finally {
      await app.query('ROLLBACK');
    }
  });
});
