import type pg from 'pg';

/** Functions of schema public whose body still names a table that migration 0006 renamed. */
export async function findStaleFunctions(client: pg.Client): Promise<string[]> {
  const { rows } = await client.query<{ proname: string }>(
    `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~ '\\m(memberships|membership_roles|audit_events|outbox)\\M' ORDER BY proname`,
  );
  return rows.map((r) => r.proname);
}
