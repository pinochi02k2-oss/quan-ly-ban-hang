import pg from 'pg';

/**
 * The read-only preflight of O-08 (ADR-016 amendment of 2026-12-17, C-4), to run before a database that holds real data
 * is used with the O-08 rule. O-08 closes a FAILED_RETRYABLE row whose item can no longer be sent when the row was never
 * marked uncertain. The marker columns came with migration 0046, but the application writes them only since migration
 * 0048 (its grant to lsc_app): a row written before 0048 carries no marker even if its send may have been accepted (a 5xx
 * under the old rules), so the rule must not meet such a row: O1 must find none.
 *
 * O1 counts every API row in FAILED_RETRYABLE without a marker created before 0048 was applied (all of them when 0048 is
 * not recorded). It over-counts on purpose: a row created before 0048 but failed only later is counted too; a person
 * looks at each one (with the carrier) before the rule is used. O2 lists the rows O-08 has already closed.
 *
 * Same conditions as the 0041 preflight: a READ ONLY transaction that is always rolled back, counts only, as the table
 * owner (DATABASE_ADMIN_URL), because row-level security would hide other tenants' rows from lsc_app.
 */
export type PreflightO08CheckId = 'O1' | 'O2';

export interface PreflightO08Check {
  readonly id: PreflightO08CheckId;
  readonly blocking: boolean;
  readonly description: string;
  readonly sql: string;
}

const APPLIED_0048 = `(SELECT h.applied_at FROM public.schema_migrations h WHERE h.name = '0048_r12_marker_grant.sql')`;

export const PREFLIGHT_O08_CHECKS: readonly PreflightO08Check[] = Object.freeze([
  {
    id: 'O1',
    blocking: true,
    description: 'API rows in FAILED_RETRYABLE without an uncertain marker, created before migration 0048, when the application began to write the marker (a person checks each with the carrier)',
    sql: `SELECT count(*)::int AS n FROM public.carrier_batch_results r
           WHERE r.status = 'FAILED_RETRYABLE' AND r.source = 'API' AND r.uncertain_at IS NULL
             AND r.created_at < coalesce(${APPLIED_0048}, 'infinity'::timestamptz)`,
  },
  {
    id: 'O2',
    blocking: false,
    description: 'rows already closed by O-08 (FAILED_FINAL, STALE_AFTER_FAILURE)',
    sql: `SELECT count(*)::int AS n FROM public.carrier_batch_results WHERE status = 'FAILED_FINAL' AND last_error_code = 'STALE_AFTER_FAILURE'`,
  },
]);

export interface PreflightO08Result {
  readonly checks: readonly { readonly id: PreflightO08CheckId; readonly blocking: boolean; readonly description: string; readonly count: number }[];
  /** True when no blocking check found a row. */
  readonly passes: boolean;
}

export async function preflightO08(adminUrl: string): Promise<PreflightO08Result> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const checks = [];
      for (const c of PREFLIGHT_O08_CHECKS) {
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
