import pg from 'pg';

/**
 * The preflight of migration 0041 (ADR-016 R-14) as a read-only check, to run before a deployment and on a
 * restore-drill copy. The same queries open the migration's DO block
 * (`migrations/0041_one_live_submission_per_order.sql`); keep the two in step.
 *
 * Blocking checks (P1–P3) make the migration roll back when they find rows. Listed checks (P5, P6) are for a person
 * to look at and block nothing. P4 needs no query: `id` is the primary key of order_export_items.
 *
 * It runs in a READ ONLY transaction that is always rolled back, and only reads counts. Connect as the table owner
 * (DATABASE_ADMIN_URL): through lsc_app, row-level security would hide other tenants' rows.
 */
export type PreflightCheckId = 'P1' | 'P2' | 'P3' | 'P5' | 'P6';

export interface PreflightCheck {
  readonly id: PreflightCheckId;
  readonly blocking: boolean;
  readonly description: string;
  readonly sql: string;
}

export const PREFLIGHT_0041_CHECKS: readonly PreflightCheck[] = Object.freeze([
  {
    id: 'P1',
    blocking: true,
    description: 'orders with more than one live carrier_batch_results row (status <> FAILED_FINAL)',
    sql: `SELECT count(*)::int AS n FROM (SELECT 1 FROM public.carrier_batch_results WHERE status <> 'FAILED_FINAL' GROUP BY tenant_id, order_id HAVING count(*) > 1) d`,
  },
  {
    id: 'P2',
    blocking: true,
    description: 'carrier_batch_results rows whose order_id differs from their export item',
    sql: `SELECT count(*)::int AS n FROM public.carrier_batch_results r JOIN public.order_export_items e ON e.tenant_id = r.tenant_id AND e.id = r.export_item_id WHERE e.order_id <> r.order_id`,
  },
  {
    id: 'P3',
    blocking: true,
    description: 'FAILED_FINAL carrier_batch_results rows with a waybill',
    sql: `SELECT count(*)::int AS n FROM public.carrier_batch_results WHERE status = 'FAILED_FINAL' AND waybill IS NOT NULL`,
  },
  {
    id: 'P5',
    blocking: false,
    description: 'FAILED_FINAL rows with attempts > 1 (for a person to check under R-12)',
    sql: `SELECT count(*)::int AS n FROM public.carrier_batch_results WHERE status = 'FAILED_FINAL' AND attempts > 1`,
  },
  {
    id: 'P6',
    blocking: false,
    description: 'orders with more than one shipment',
    sql: `SELECT count(*)::int AS n FROM (SELECT 1 FROM public.shipments GROUP BY tenant_id, order_id HAVING count(*) > 1) d`,
  },
]);

export interface PreflightResult {
  readonly checks: readonly { readonly id: PreflightCheckId; readonly blocking: boolean; readonly description: string; readonly count: number }[];
  /** True when no blocking check found a row: the migration's preflight would pass on this data, as it is now. */
  readonly passes: boolean;
}

export async function preflight0041(adminUrl: string): Promise<PreflightResult> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const checks = [];
      for (const c of PREFLIGHT_0041_CHECKS) {
        const { rows } = await client.query<{ n: number }>(c.sql);
        checks.push({ id: c.id, blocking: c.blocking, description: c.description, count: rows[0]?.n ?? 0 });
      }
      return { checks, passes: checks.every((c) => !c.blocking || c.count === 0) };
    } finally {
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
}
